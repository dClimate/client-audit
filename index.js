import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { runJsCase } from "./js-runner.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function main() {
  const casesPath = process.argv[2] ?? "cases/sample-cases.json";
  const resolvedCasesPath = path.isAbsolute(casesPath)
    ? casesPath
    : path.join(__dirname, casesPath);

  const casesRaw = fs.readFileSync(resolvedCasesPath, "utf8");
  const cases = JSON.parse(casesRaw);

  let failures = 0;

  for (const testCase of cases) {
    console.log(`\nCase: ${testCase.name ?? testCase.request?.dataset}`);

    const jsResult = await safeRunJs(testCase);
    const pyResult = safeRunPy(testCase);

    if (jsResult.error || pyResult.error) {
      failures += 1;
      if (jsResult.error) console.error(`  JS error: ${jsResult.error}`);
      if (pyResult.error) console.error(`  Python error: ${pyResult.error}`);
      continue;
    }

    const issues = compareResults(jsResult, pyResult, testCase);

    if (issues.length === 0) {
      console.log("  ✅ match");
      logPreview(jsResult, pyResult)
    } else {
      failures += 1;
      for (const issue of issues) {
        console.log(`  ❌ ${issue}`);
      }
      logPreview(jsResult, pyResult);
    }
  }

  if (failures > 0) {
    console.error(`\n${failures} case(s) failed`);
    process.exit(1);
  }

  console.log("\nAll cases passed");
}

async function safeRunJs(testCase) {
  try {
    const result = await runJsCase(testCase);
    return { ...result, stats: summarizeValues(result.values) };
  } catch (error) {
    return { error: error?.message ?? String(error) };
  }
}

function safeRunPy(testCase) {
  const input = JSON.stringify(testCase);
  const uvArgs = [
    "run",
    "--directory",
    path.join(__dirname, "..", "dclimate-client-py"),
    "python",
    path.join(__dirname, "py_runner.py"),
  ];

  const proc = spawnSync("uv", uvArgs, {
    cwd: __dirname,
    input,
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  });

  if (proc.error) {
    return { error: `uv run failed: ${proc.error.message}` };
  }

  if (proc.status !== 0) {
    return {
      error: proc.stderr || proc.stdout || `Python exited with ${proc.status}`,
    };
  }

  try {
    const parsed = JSON.parse(proc.stdout);
    return { ...parsed, stats: summarizeValues(parsed.values) };
  } catch (error) {
    return { error: `Failed to parse Python output: ${error}` };
  }
}

function compareResults(jsResult, pyResult, testCase) {
  const tolerance = testCase.tolerance ?? 1e-6;
  const issues = [];

  issues.push(...compareMetadata(jsResult.metadata, pyResult.metadata));
  issues.push(...compareStats(jsResult.stats, pyResult.stats, tolerance));

  return issues;
}

function compareMetadata(jsMeta = {}, pyMeta = {}) {
  const fieldsToCheck = ["collection", "dataset", "variant", "cid", "url", "source"];
  const issues = [];

  for (const field of fieldsToCheck) {
    const a = jsMeta?.[field];
    const b = pyMeta?.[field];
    if (a && b && a !== b) {
      issues.push(`metadata mismatch for ${field}: js="${a}" python="${b}"`);
    }
  }

  return issues;
}

function compareStats(jsStats, pyStats, tolerance) {
  if (!jsStats || !pyStats) {
    return ["missing stats from one of the clients"];
  }

  const issues = [];
  if (jsStats.count !== pyStats.count) {
    issues.push(`value count differs (js=${jsStats.count}, py=${pyStats.count})`);
  }

  for (const key of ["mean", "min", "max"]) {
    const a = jsStats[key];
    const b = pyStats[key];
    if (a === null || b === null) continue;
    if (Math.abs(a - b) > tolerance) {
      issues.push(`${key} differs beyond tolerance (js=${a}, py=${b})`);
    }
  }

  const sampleLen = Math.min(jsStats.sample.length, pyStats.sample.length);
  for (let i = 0; i < sampleLen; i += 1) {
    const a = jsStats.sample[i];
    const b = pyStats.sample[i];
    if (a === null || b === null) continue;
    if (Math.abs(a - b) > tolerance) {
      issues.push(`sample[${i}] differs beyond tolerance (js=${a}, py=${b})`);
      break;
    }
  }

  return issues;
}

function summarizeValues(values = []) {
  const numeric = values.filter(
    (value) => typeof value === "number" && Number.isFinite(value)
  );

  if (numeric.length === 0) {
    return { count: 0, mean: null, min: null, max: null, sample: [] };
  }

  const count = numeric.length;
  const sum = numeric.reduce((acc, value) => acc + value, 0);
  const mean = sum / count;
  const min = Math.min(...numeric);
  const max = Math.max(...numeric);
  const sample = numeric.slice(0, 5);

  return { count, mean, min, max, sample };
}

function logPreview(jsResult, pyResult) {
  const preview = (label, stats) => {
    console.log(
      `  ${label}: count=${stats?.count} mean=${stats?.mean} min=${stats?.min} max=${stats?.max} sample=${JSON.stringify(stats?.sample ?? [])}`
    );
  };
  preview("js", jsResult.stats);
  preview("py", pyResult.stats);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
