import assert from "node:assert/strict";
import test from "node:test";

import {
  computeConfidence,
  findBaselineMetric,
  findBestMetric,
  isBetter,
  sortedMedian,
} from "../core/stats.ts";

const run = (metric, status = "keep", segment = 0) => ({ metric, status, segment });

test("isBetter respects direction", () => {
  assert.equal(isBetter(5, 10, "lower"), true);
  assert.equal(isBetter(15, 10, "lower"), false);
  assert.equal(isBetter(15, 10, "higher"), true);
  assert.equal(isBetter(5, 10, "higher"), false);
});

test("sortedMedian: odd, even, empty", () => {
  assert.equal(sortedMedian([3, 1, 2]), 2);
  assert.equal(sortedMedian([4, 1, 3, 2]), 2.5);
  assert.equal(sortedMedian([]), 0);
});

test("findBaselineMetric is first run in segment", () => {
  const results = [run(100), run(90), run(80)];
  assert.equal(findBaselineMetric(results, 0), 100);
  assert.equal(findBaselineMetric([], 0), null);
});

test("findBestMetric picks best kept by direction", () => {
  const results = [run(100), run(80), run(120, "discard")];
  assert.equal(findBestMetric(results, 0, "lower"), 80);
  assert.equal(findBestMetric(results, 0, "higher"), 100);
});

test("computeConfidence returns null below 3 points", () => {
  assert.equal(computeConfidence([run(100), run(90)], 0, "lower"), null);
});

test("computeConfidence returns null when MAD is 0", () => {
  const results = [run(100), run(100), run(100)];
  assert.equal(computeConfidence(results, 0, "lower"), null);
});

test("computeConfidence = |best - baseline| / MAD", () => {
  // values [100, 95, 80], median 95, deviations [5,0,15], MAD 5
  // baseline 100, best kept 80 -> |80-100|/5 = 4
  const results = [run(100), run(95), run(80)];
  assert.equal(computeConfidence(results, 0, "lower"), 4);
});

test("computeConfidence ignores other segments", () => {
  const results = [run(100, "keep", 1), run(95, "keep", 1), run(80, "keep", 1), run(999, "keep", 0)];
  assert.equal(computeConfidence(results, 1, "lower"), 4);
});
