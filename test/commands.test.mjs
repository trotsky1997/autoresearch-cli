import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, test } from "node:test";

import { cmdInit, cmdLog, cmdRun } from "../core/commands.ts";
import { cleanup, dirtyFile, fileContains, git, makeRepo, readLog } from "./helpers/fixtures.mjs";

const repos = [];
function repo(opts) {
  const d = makeRepo(opts);
  repos.push(d);
  return d;
}
after(() => repos.forEach(cleanup));

const initDefault = (dir) =>
  cmdInit(dir, { name: "demo", metricName: "total_ms", metricUnit: "ms", direction: "lower" });

// --- init -----------------------------------------------------------------

test("init writes a config header to log.jsonl", () => {
  const dir = repo();
  const r = initDefault(dir);
  assert.equal(r.ok, true);
  const log = readLog(dir);
  assert.equal(log.length, 1);
  assert.equal(log[0].type, "config");
  assert.equal(log[0].metricName, "total_ms");
  assert.equal(log[0].bestDirection, "lower");
});

test("re-init opens a new segment and resets baseline", () => {
  const dir = repo();
  initDefault(dir);
  cmdRun(dir, {});
  cmdLog(dir, { metric: 100, status: "keep", description: "baseline", metrics: { mem_mb: 50 } });

  const r = cmdInit(dir, { name: "demo", metricName: "total_ms", metricUnit: "ms", direction: "lower" });
  assert.equal(r.data.reinitialized, true);
  assert.equal(r.data.segment, 1);
});

// --- run -------------------------------------------------------------------

test("run refuses before init", () => {
  const dir = repo();
  const r = cmdRun(dir, {});
  assert.equal(r.ok, false);
  assert.equal(r.data.error, "not_initialized");
});

test("run parses primary + secondary metrics from measure.sh", () => {
  const dir = repo();
  initDefault(dir);
  const r = cmdRun(dir, {});
  assert.equal(r.ok, true);
  assert.equal(r.data.benchPassed, true);
  assert.equal(r.data.primary, 100);
  assert.equal(r.data.measureSource, "script");
  assert.deepEqual(r.data.metrics, { total_ms: 100, mem_mb: 50 });
});

test("run reports failure when measure.sh exits nonzero", () => {
  const dir = repo({ measure: "#!/bin/bash\necho METRIC total_ms=1\nexit 3\n" });
  initDefault(dir);
  const r = cmdRun(dir, {});
  assert.equal(r.data.benchPassed, false);
  assert.equal(r.data.exitCode, 3);
});

test("run prefers a just recipe when available", { skip: !hasJust() }, () => {
  const dir = repo({ justfile: "measure:\n\t@echo METRIC total_ms=42\n", measure: null });
  initDefault(dir);
  const r = cmdRun(dir, {});
  assert.equal(r.data.measureSource, "just");
  assert.equal(r.data.primary, 42);
});

test("run errors when no measurement contract exists", () => {
  const dir = repo({ measure: null });
  initDefault(dir);
  assert.throws(() => cmdRun(dir, {}), /measurement contract/i);
});

test("run runs checks after a passing benchmark; checks time excluded", () => {
  const dir = repo({ checks: "#!/bin/bash\nexit 0\n" });
  initDefault(dir);
  const r = cmdRun(dir, {});
  assert.equal(r.data.checks.ran, true);
  assert.equal(r.data.checks.pass, true);
  // primary metric is the measure value, untouched by checks
  assert.equal(r.data.primary, 100);
});

test("failing checks make run not-ok and gate a later keep", () => {
  const dir = repo({ checks: "#!/bin/bash\nexit 1\n" });
  initDefault(dir);
  const run = cmdRun(dir, {});
  assert.equal(run.data.checks.pass, false);
  assert.equal(run.ok, false);

  const log = cmdLog(dir, { metric: 100, status: "keep", description: "x", metrics: { mem_mb: 50 } });
  assert.equal(log.ok, false);
  assert.equal(log.data.error, "checks_failed_cannot_keep");
});

// --- log -------------------------------------------------------------------

test("log keep commits the working-tree change", () => {
  const dir = repo();
  initDefault(dir);
  cmdRun(dir, {});
  dirtyFile(dir);
  const r = cmdLog(dir, { metric: 100, status: "keep", description: "first", metrics: { mem_mb: 50 } });
  assert.equal(r.ok, true);
  assert.equal(r.data.status, "keep");
  assert.match(git(dir, ["log", "-1", "--pretty=%s"]), /first/);
  const entry = readLog(dir).at(-1);
  assert.equal(entry.run, 1);
  assert.equal(entry.metric, 100);
  assert.notEqual(entry.commit, "");
});

test("log discard reverts code but preserves .auto/", () => {
  const dir = repo();
  initDefault(dir);
  cmdRun(dir, {});
  cmdLog(dir, { metric: 100, status: "keep", description: "baseline", metrics: { mem_mb: 50 } });

  dirtyFile(dir, "work.txt", "BADCHANGE\n");
  const r = cmdLog(dir, { metric: 200, status: "discard", description: "bad", metrics: { mem_mb: 50 } });
  assert.equal(r.ok, true);
  assert.equal(fileContains(dir, "work.txt", "BADCHANGE"), false);
  // .auto/ log survived
  assert.equal(readLog(dir).at(-1).status, "discard");
});

test("confidence appears from the 3rd qualifying run", () => {
  const dir = repo();
  initDefault(dir);
  const keep = (m) => {
    cmdRun(dir, {});
    dirtyFile(dir);
    return cmdLog(dir, { metric: m, status: "keep", description: "r", metrics: { mem_mb: 50 } });
  };
  assert.equal(keep(100).data.confidence, null);
  assert.equal(keep(95).data.confidence, null);
  // values [100,95,80] -> median 95, MAD 5; |80-100|/5 = 4
  assert.equal(keep(80).data.confidence, 4);
});

test("log enforces secondary-metric stickiness unless forced", () => {
  const dir = repo();
  initDefault(dir);
  cmdRun(dir, {});
  cmdLog(dir, { metric: 100, status: "keep", description: "baseline", metrics: { mem_mb: 50 } });

  // omit mem_mb -> rejected
  const missing = cmdLog(dir, { metric: 90, status: "keep", description: "r2" });
  assert.equal(missing.ok, false);
  assert.equal(missing.data.error, "missing_secondary_metrics");
  assert.deepEqual(missing.data.missing, ["mem_mb"]);

  // force bypasses
  cmdRun(dir, {});
  dirtyFile(dir);
  const forced = cmdLog(dir, { metric: 90, status: "keep", description: "r2", force: true });
  assert.equal(forced.ok, true);
});

test("log refuses before init", () => {
  const dir = repo();
  const r = cmdLog(dir, { metric: 1, status: "keep", description: "x" });
  assert.equal(r.ok, false);
  assert.equal(r.data.error, "not_initialized");
});

test("asi is recorded only when non-empty", () => {
  const dir = repo();
  initDefault(dir);
  cmdRun(dir, {});
  dirtyFile(dir);
  cmdLog(dir, {
    metric: 100,
    status: "keep",
    description: "with asi",
    metrics: { mem_mb: 50 },
    asi: { hypothesis: "try X" },
  });
  assert.deepEqual(readLog(dir).at(-1).asi, { hypothesis: "try X" });
});

// --- helpers ---------------------------------------------------------------

function hasJust() {
  try {
    execFileSync("just", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
