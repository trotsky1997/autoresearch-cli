import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, test } from "node:test";

import { appendLog, loadState, logExists, readConfig, resolveWorkDir } from "../core/session.ts";
import { cleanup, makeRepo } from "./helpers/fixtures.mjs";

const repos = [];
function repo(opts) {
  const d = makeRepo(opts);
  repos.push(d);
  return d;
}
after(() => repos.forEach(cleanup));

function writeConfig(dir, header) {
  appendLog(dir, header);
}

test("logExists is false before a config header, true after", () => {
  const dir = repo();
  assert.equal(logExists(dir), false);
  writeConfig(dir, { type: "config", name: "x", metricName: "total_ms", metricUnit: "ms", bestDirection: "lower" });
  assert.equal(logExists(dir), true);
});

test("loadState reconstructs metric/baseline/best/segments from disk", () => {
  const dir = repo();
  writeConfig(dir, { type: "config", name: "x", metricName: "total_ms", metricUnit: "ms", bestDirection: "lower" });
  appendLog(dir, { run: 1, commit: "a", metric: 100, metrics: {}, status: "keep", description: "b", timestamp: 1, segment: 0 });
  appendLog(dir, { run: 2, commit: "b", metric: 80, metrics: {}, status: "keep", description: "c", timestamp: 2, segment: 0 });

  const s = loadState(dir);
  assert.equal(s.metricName, "total_ms");
  assert.equal(s.bestDirection, "lower");
  assert.equal(s.baseline, 100);
  assert.equal(s.bestMetric, 80);
  assert.equal(s.results.length, 2);
  assert.equal(s.segmentRunCount, 2);
});

test("loadState picks up maxIterations from config.json", () => {
  const dir = repo();
  fs.writeFileSync(path.join(dir, ".auto", "config.json"), JSON.stringify({ maxIterations: 7 }));
  writeConfig(dir, { type: "config", name: "x", metricName: "total_ms", metricUnit: "ms", bestDirection: "lower" });
  assert.equal(loadState(dir).maxIterations, 7);
});

test("readConfig tolerates a missing or malformed file", () => {
  const dir = repo();
  assert.deepEqual(readConfig(dir), {});
  fs.writeFileSync(path.join(dir, ".auto", "config.json"), "{ not json");
  assert.deepEqual(readConfig(dir), {});
});

test("resolveWorkDir redirects via config.workingDir and rejects a missing dir", () => {
  const dir = repo();
  const sub = path.join(dir, "nested");
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(dir, ".auto", "config.json"), JSON.stringify({ workingDir: "nested" }));
  assert.equal(resolveWorkDir(dir), sub);

  fs.writeFileSync(path.join(dir, ".auto", "config.json"), JSON.stringify({ workingDir: "/no/such/path" }));
  assert.throws(() => resolveWorkDir(dir), /does not exist/i);
});
