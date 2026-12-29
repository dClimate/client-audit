"""Evaluate the shared inputs in one Python process, without live services."""

import asyncio
import json
import sys
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import geopandas as gpd
import httpx
import numpy as np
import pandas as pd
import xarray as xr
from shapely.geometry import shape
from zarr.core.buffer import default_buffer_prototype
from zarr.storage import MemoryStore

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "dclimate-client-py"))

from dclimate_client_py import stac_catalog
from dclimate_client_py.concatenate import concatenate_datasets
from dclimate_client_py.geotemporal_data import GeotemporalData
from dclimate_client_py.ipfs_retrieval import _check_coordinate_size


def catalog(data):
    def send(client, request, **kwargs):
        key = request.url.path.split("/")[2]
        return httpx.Response(200, content=data["blocks"][key], request=request)

    with patch.object(httpx.Client, "send", send):
        root = stac_catalog.load_stac_catalog("https://audit.invalid", data["root"])
        names = stac_catalog.list_available_datasets(root)["weather"]["types"]
        chosen = stac_catalog.resolve_dataset_from_stac(
            root, "weather", "rain-daily", variant=data.get("variant")
        )
        return {"names": sorted(names), "cid": chosen.cid}


async def run(operation, data):
    if operation == "catalog":
        return catalog(data)

    if operation == "coordinate":
        buffer = default_buffer_prototype().buffer
        store = MemoryStore(
            store_dict={
                key: buffer.from_bytes(json.dumps(value).encode())
                for key, value in data["nodes"].items()
            }
        )
        _check_coordinate_size(store, None, data["limit"])
        return "accepted"

    if operation in ("polygon", "point", "pairs"):
        coords = dict(data["coords"])
        if "range" in data:
            coords["time"] = pd.to_datetime(coords["time"], utc=True).tz_localize(None)
        dataset = xr.Dataset(
            {"rain": (("time", "latitude", "longitude"), np.array(data["values"]))},
            coords=coords,
        )
        grid = GeotemporalData(dataset, "synthetic")
        if operation == "pairs":
            result = grid.point(
                xr.DataArray(data["latitude"], dims="point"),
                xr.DataArray(data["longitude"], dims="point"),
            )
            return result.data["rain"].transpose("point", "time").values.tolist()
        if operation == "polygon":
            mask = gpd.GeoSeries([shape(data["polygon"])], crs=4326)
            result = grid.polygons(mask.array, point_limit=data["limit"])
        else:
            result = grid.point(data["latitude"], data["longitude"])
            if "range" in data:
                result = result.time_range(
                    datetime.fromisoformat(data["range"]["start"]),
                    datetime.fromisoformat(data["range"]["end"]),
                )
        return result.data["rain"].values.tolist()

    if operation == "concat":
        datasets = [
            xr.Dataset(
                {"rain": (("time", "latitude"), [[2 * i + 1, 2 * i + 2]])},
                coords={"time": [i], "latitude": np.array(labels, dtype=dtype)},
            )
            for i, (labels, dtype) in enumerate(
                [(data["first"], np.float64), (data["second"], np.float32)]
            )
        ]
        try:
            joined = await concatenate_datasets(datasets)
        except xr.AlignmentError as error:
            if "latitude" in str(error):
                return {"error": "GridMismatch"}
            raise
        return joined["rain"].values.tolist()

    raise ValueError(f"Unknown operation {operation}")


async def main():
    results = []
    for case in json.load(sys.stdin):
        try:
            results.append(await run(case["operation"], case["input"]))
        except Exception as error:
            results.append({"error": type(error).__name__, "detail": str(error)})
    json.dump(results, sys.stdout, allow_nan=False)


if __name__ == "__main__":
    asyncio.run(main())
