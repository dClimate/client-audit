import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildCases } from "./cases/contracts.js";
import {
  GeoTemporalDataset, listAvailableDatasetsFromStac, loadStacCatalog, resolveDatasetFromStac,
} from "../dclimate-client-js/dist/node/index.js";
import { concatenateVariants } from "../dclimate-client-js/dist/node/actions/concatenate-variants.js";
import { checkDatasetSize } from "../dclimate-client-js/dist/node/ipfs/coordinate-size.js";

// Use the sibling checkout's jaxray, including its exact Dataset class.
const client = createRequire(new URL("../dclimate-client-js/package.json", import.meta.url));
const { DataArray, Dataset } = await import(pathToFileURL(client.resolve("@dclimate/jaxray")));

async function catalog({ root, blocks, variant }, index) {
  // A distinct origin per case prevents a cached good response hiding a bad one.
  const gateway = "https://case-" + index + ".invalid";
  const original = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const { pathname, origin } = new URL(url);
    const key = pathname.split("/")[2];
    if (origin !== gateway || !Object.hasOwn(blocks, key)) throw new Error("Unknown request " + url);
    return new Response(blocks[key]);
  };
  try {
    const result = await loadStacCatalog(gateway, root);
    const [collection] = listAvailableDatasetsFromStac(result);
    const names = collection.datasets.map(d => d.dataset).sort();
    const { cid } = resolveDatasetFromStac(result, "weather", "rain-daily", variant);
    return { names, cid };
  } finally {
    globalThis.fetch = original;
  }
}

async function runJS({ operation, input }, index) {
  switch (operation) {
    case "catalog":
      return catalog(input, index);
    case "coordinate": {
      const store = {
        listMetadataKeys: () => Object.keys(input.nodes),
        get: async key => Buffer.from(JSON.stringify(input.nodes[key.replace(/^\//, "")])),
      };
      await checkDatasetSize(store, undefined, { maxCoordinateBytes: input.limit });
      return "accepted";
    }
    case "pairs":
    case "polygon":
    case "point": {
      const array = new DataArray(input.values, {
        dims: ["time", "latitude", "longitude"], coords: input.coords,
      });
      const grid = new GeoTemporalDataset(new Dataset({ rain: array }), { dataset: "rain" });
      let result;
      if (operation === "pairs") {
        result = await grid.points(input.latitude, input.longitude);
      } else if (operation === "polygon") {
        result = await grid.polygons(input.polygon, { pointLimit: input.limit });
      } else {
        result = await grid.point(input.latitude, input.longitude);
        if (input.range) result = await result.timeRange(input.range);
      }
      return (await result.getVariable("rain").compute()).values;
    }
    case "concat": {
      const variants = [input.first, input.second.map(Math.fround)].map((latitude, i) => ({
        variant: { variant: String(i), concatPriority: i + 1, concatDimension: "time" },
        dataset: new Dataset({
          rain: new DataArray([[2 * i + 1, 2 * i + 2]], {
            dims: ["time", "latitude"], coords: { time: [i], latitude },
          }),
        }),
      }));
      try {
        const joined = await concatenateVariants(variants);
        return (await joined.getVariable("rain").compute()).values;
      } catch (error) {
        // The client or the underlying array library can reject the mismatch.
        if (error.message.includes("different 'latitude' coordinates") ||
            error.message.includes("Coordinates of dimension 'latitude' differ")) {
          return { error: "GridMismatch" };
        }
        throw error;
      }
    }
    default:
      throw new Error("Unknown operation " + operation);
  }
}

function runPython(inputs) {
  const relative = path => fileURLToPath(new URL(path, import.meta.url));
  const result = spawnSync("uv", [
    "run", "--no-sync", "--offline", "--directory", relative("../dclimate-client-py"),
    "python", relative("contracts.py"),
  ], { input: JSON.stringify(inputs), encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr || "Python runner failed");
  const results = JSON.parse(result.stdout);
  assert.equal(results.length, inputs.length, "Python returned incomplete results");
  return results;
}

const cases = await buildCases();
assert.ok(cases.length, "No offline cases");
const python = runPython(cases.map(({ operation, input }) => ({ operation, input })));
let failed = 0;
for (const [index, test] of cases.entries()) {
  const js = await runJS(structuredClone(test), index)
    .catch(error => ({ error: error.name, detail: error.message }));
  const mismatches = [];
  for (const [language, actual] of [["JS", js], ["Python", python[index]]]) {
    const result = actual?.error ? { error: actual.error } : actual;
    try {
      assert.deepEqual(result, test.expected);
    } catch (error) {
      mismatches.push(language + ": " + error.message + (actual?.detail ? " " + actual.detail : ""));
    }
  }
  if (mismatches.length) {
    failed++;
    console.error("FAIL " + test.name + "\n" + mismatches.join("\n"));
  } else {
    console.log("PASS " + test.name);
  }
}
console.log((cases.length - failed) + "/" + cases.length + " offline cases passed");
if (failed) process.exitCode = 1;
