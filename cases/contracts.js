import { CID } from "multiformats/cid";
import { sha256 } from "multiformats/hashes/sha2";

// Both clients get exactly the same bytes. Only the gateway is simulated.
async function catalog(declaration) {
  const blocks = {};
  async function put(document) {
    const text = JSON.stringify({ stac_version: "1.0.0", ...document });
    const digest = await sha256.digest(new TextEncoder().encode(text));
    const key = CID.createV1(0x55, digest).toString();
    blocks[key] = text;
    return key;
  }

  async function item(variant, properties) {
    const cid = await put({
      type: "Feature", id: "weather-rain-daily-" + variant, geometry: null,
      properties: { datetime: "2025-01-01T00:00:00Z", ...properties },
      assets: { data: { href: "ipfs://" + variant } }, links: [],
    });
    return { rel: "item", href: "ipfs://" + cid };
  }

  const types = { "dclimate:types": ["rain-daily"] };
  const collection = await put({
    type: "Catalog", id: "weather", description: "Weather",
    ...(declaration === "collection" && types),
    links: [
      await item("final", {}),
      await item("prelim", { "dclimate:dataset_id": "rain-daily" }),
    ],
  });
  const org = await put({
    type: "Catalog", id: "example", description: "Example",
    links: [{
      rel: "child", href: "ipfs://" + collection, "dclimate:id": "weather",
      ...(declaration === "link" && types),
    }],
  });
  const root = await put({
    type: "Catalog", id: "root", description: "Root",
    links: [{
      rel: "child", href: "ipfs://" + org, "dclimate:id": "example",
      "dclimate:collections": ["weather"], "dclimate:datasets": ["weather/wind"],
    }],
  });
  return { root, blocks };
}

function coordinate(dataType) {
  const numeric = dataType === "float64";
  return {
    "zarr.json": { zarr_format: 3, node_type: "group", attributes: {} },
    "station/zarr.json": {
      zarr_format: 3, node_type: "array", dimension_names: ["station"],
      shape: [2], data_type: dataType, fill_value: numeric ? 0 : "",
      chunk_grid: { name: "regular", configuration: { chunk_shape: [2] } },
      chunk_key_encoding: { name: "default", configuration: { separator: "/" } },
      codecs: numeric
        ? [{ name: "bytes", configuration: { endian: "little" } }]
        : [{ name: dataType === "string" ? "vlen-utf8" : "vlen-bytes" }],
      attributes: {},
    },
  };
}

const grid = {
  coords: { time: [0, 1, 2], latitude: [0, 10], longitude: [0, 10] },
  values: [[[1, 2], [3, 4]], [[5, 6], [7, 8]], [[9, 10], [11, 12]]],
};
const tiny = {
  type: "Polygon", coordinates: [[[1, 1], [2, 1], [2, 2], [1, 2], [1, 1]]],
};

export async function buildCases() {
  const cases = [];
  function add(name, operation, input, expected) {
    cases.push({ name, operation, input, expected });
  }

  for (const source of ["link", "collection"]) {
    add("declaration on " + source, "catalog", await catalog(source),
      { names: ["rain-daily", "wind"], cid: "final" });
  }
  const { root, blocks } = await catalog("link");
  for (const suffix of ["", "/", "?filename=root.json", "#root"]) {
    const substituted = { ...blocks, [root]: blocks[root].replace('"Root"', '"Changed"') };
    add("changed block at CID" + suffix, "catalog",
      { root: root + suffix, blocks: substituted }, { error: "ContentVerificationError" });
  }
  add("valid block with query", "catalog",
    { blocks, root: root + "?download=1", variant: "prelim" },
    { names: ["rain-daily", "wind"], cid: "prelim" });

  for (const dtype of ["string", "bytes", "float64"]) {
    add(dtype + " coordinate", "coordinate", { nodes: coordinate(dtype), limit: 65536 },
      dtype === "float64" ? "accepted" : { error: "CoordinatesTooLargeError" });
  }
  add("numeric coordinate above budget", "coordinate",
    { nodes: coordinate("float64"), limit: 1 }, { error: "CoordinatesTooLargeError" });

  add("nearest cell above limit", "polygon", { ...grid, polygon: tiny, limit: 2 },
    { error: "SelectionTooLargeError" });
  add("nearest cell at limit", "polygon", { ...grid, polygon: tiny, limit: 3 }, [1, 5, 9]);
  const outside = {
    type: "Polygon", coordinates: [[[30, 30], [31, 30], [31, 31], [30, 31], [30, 30]]],
  };
  add("polygon outside grid", "polygon", { ...grid, polygon: outside, limit: 12 },
    { error: "NoDataFoundError" });
  add("longitude wraps", "point", { ...grid, latitude: 10, longitude: 370 }, [4, 8, 12]);
  add("ordinary point", "point", { ...grid, latitude: 0, longitude: 10 }, [2, 6, 10]);
  add("paired points in request order", "pairs",
    { ...grid, latitude: [10, 0], longitude: [360, 10] }, [[3, 7, 11], [2, 6, 10]]);
  const time = ["2025-01-01T00:00:00Z", "2025-01-01T01:00:00Z", "2025-01-01T02:00:00Z"];
  const range = { start: "2025-01-01T02:00:00+01:00", end: time[2] };
  for (const descending of [false, true]) {
    const coords = { ...grid.coords, time: descending ? [...time].reverse() : time };
    add(descending ? "descending time" : "inclusive UTC range", "point",
      { ...grid, coords, latitude: 0, longitude: 0, range }, descending ? [1, 5] : [5, 9]);
  }

  // At 40 degrees the next float32 label is exactly 2^-18 degrees away.
  const step = 2 ** -18;
  add("shift by one cell", "concat",
    { first: [40, 40 + step], second: [40 + step, 40 + 2 * step] },
    { error: "GridMismatch" });
  add("same labels at different precision", "concat",
    { first: [0.1, 0.2], second: [0.1, 0.2] }, [[1, 2], [3, 4]]);
  return cases;
}
