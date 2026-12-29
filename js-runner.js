import { DClimateClient } from "../dclimate-client-js/dist/node/index.js";

const DEFAULT_PRECISION = 6;

export async function runJsCase(testCase) {
  const precision = testCase.precision ?? DEFAULT_PRECISION;
  const jsOptions = testCase.js ?? {};

  const client = new DClimateClient({
    gatewayUrl: jsOptions.gatewayUrl,
    ipfsElements: jsOptions.ipfsElements,
  });

  const [dataset, metadata] = await client.loadDataset({
    request: testCase.request,
    options: {
      gatewayUrl: jsOptions.gatewayUrl,
      cid: jsOptions.cid,
      autoConcatenate: Boolean(testCase.autoConcatenate),
    },
  });

  let current = dataset;
  if (testCase.selection?.point) {
    const { latitude, longitude, options } = testCase.selection.point;
    current = await current.point(latitude, longitude, options);
  }
  if (testCase.selection?.timeRange) {
    current = await current.timeRange(testCase.selection.timeRange);
  }

  const availableVariables = current.variables;
  const candidate = testCase.variable ?? testCase.request?.dataset;
  const variable =
    candidate && availableVariables.includes(candidate)
      ? candidate
      : availableVariables[0];

  if (!variable) {
    throw new Error("No variables available on dataset");
  }

  const values = await extractValues(current, variable, precision);

  return {
    origin: "js",
    metadata: sanitizeMetadata(metadata),
    selectedVariable: variable,
    variables: current.variables,
    coords: summarizeCoords(current),
    values,
  };
}

async function extractValues(dataset, varName, precision) {
  const records = await dataset.toRecords(varName, { precision });
  // A record's other numeric fields are coordinates, not measurements.
  return records.map(record => {
    const value = record.value;
    if (value === null || Number.isNaN(value)) return null;
    if (!Number.isFinite(value)) throw new Error(`Invalid value for ${varName}`);
    return value;
  });
}

function sanitizeMetadata(metadata) {
  const { fetchedAt, ...rest } = metadata ?? {};
  if (fetchedAt instanceof Date) {
    return { ...rest, fetchedAt: fetchedAt.toISOString() };
  }
  return rest;
}

function summarizeCoords(dataset) {
  const sizes = dataset.data?.sizes ?? {};
  const coords = dataset.coords ?? {};
  return {
    dimensions: Object.fromEntries(
      Object.entries(sizes).map(([key, value]) => [key, Number(value)])
    ),
    coordKeys: Object.keys(coords),
  };
}
