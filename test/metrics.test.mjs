import assert from "node:assert/strict";
import test from "node:test";

import { inferMetricUnit, metricsToObject, parseMetricLines } from "../core/metrics.ts";

test("parseMetricLines extracts name=value pairs", () => {
  const out = "noise\nMETRIC total_µs=15200\nMETRIC compile_µs=4200\nmore noise";
  const m = parseMetricLines(out);
  assert.equal(m.get("total_µs"), 15200);
  assert.equal(m.get("compile_µs"), 4200);
  assert.equal(m.size, 2);
});

test("parseMetricLines: last duplicate wins", () => {
  const m = parseMetricLines("METRIC x=1\nMETRIC x=2");
  assert.equal(m.get("x"), 2);
});

test("parseMetricLines rejects non-finite and polluting names", () => {
  const m = parseMetricLines("METRIC a=Infinity\nMETRIC b=NaN\nMETRIC __proto__=5\nMETRIC c=3");
  assert.equal(m.has("a"), false);
  assert.equal(m.has("b"), false);
  assert.equal(m.has("__proto__"), false);
  assert.equal(m.get("c"), 3);
});

test("parseMetricLines requires line anchoring", () => {
  // METRIC not at line start should not match
  const m = parseMetricLines("prefix METRIC x=1");
  assert.equal(m.size, 0);
});

test("metricsToObject excludes the primary", () => {
  const m = new Map([["total_µs", 100], ["mem_mb", 50]]);
  const obj = metricsToObject(m, "total_µs");
  assert.deepEqual(obj, { mem_mb: 50 });
});

test("inferMetricUnit from suffix", () => {
  assert.equal(inferMetricUnit("total_µs"), "µs");
  assert.equal(inferMetricUnit("build_ms"), "ms");
  assert.equal(inferMetricUnit("wall_s"), "s");
  assert.equal(inferMetricUnit("heap_kb"), "kb");
  assert.equal(inferMetricUnit("rss_mb"), "mb");
  assert.equal(inferMetricUnit("count"), "");
});
