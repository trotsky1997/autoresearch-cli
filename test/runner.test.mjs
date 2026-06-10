import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, test } from "node:test";

import { resolveChecks, resolveMeasure, runChecks, runMeasure } from "../core/runner.ts";
import { cleanup, makeRepo } from "./helpers/fixtures.mjs";

const repos = [];
function repo(opts) {
  const d = makeRepo(opts);
  repos.push(d);
  return d;
}
after(() => repos.forEach(cleanup));

test("resolveMeasure picks the .auto/measure.sh script", () => {
  const dir = repo();
  const r = resolveMeasure(dir);
  assert.equal(r.source, "script");
  assert.match(r.describe, /measure\.sh$/);
});

test("resolveMeasure throws with no contract", () => {
  const dir = repo({ measure: null });
  assert.throws(() => resolveMeasure(dir), /measurement contract/i);
});

test("resolveChecks returns none when no checks exist", () => {
  const dir = repo();
  assert.equal(resolveChecks(dir).source, "none");
});

test("resolveChecks finds .auto/checks.sh", () => {
  const dir = repo({ checks: "#!/bin/bash\nexit 0\n" });
  assert.equal(resolveChecks(dir).source, "script");
});

test("runMeasure times the run and returns the outcome", () => {
  const dir = repo({ measure: "#!/bin/bash\nsleep 0.05\necho METRIC total_ms=10\n" });
  const r = runMeasure(dir, 30);
  assert.equal(r.exitCode, 0);
  assert.equal(r.timedOut, false);
  assert.ok(r.durationMs >= 40, `expected >=40ms, got ${r.durationMs}`);
  assert.match(r.stdout, /METRIC total_ms=10/);
});

test("runMeasure marks timeout when the script exceeds the limit", () => {
  const dir = repo({ measure: "#!/bin/bash\nsleep 5\n" });
  const r = runMeasure(dir, 1);
  assert.equal(r.timedOut, true);
});

test("runChecks reports pass/fail and is a no-op when absent", () => {
  const none = repo();
  assert.equal(runChecks(none, 30).ran, false);

  const passing = repo({ checks: "#!/bin/bash\nexit 0\n" });
  assert.equal(runChecks(passing, 30).pass, true);

  const failing = repo({ checks: "#!/bin/bash\necho boom >&2\nexit 1\n" });
  const r = runChecks(failing, 30);
  assert.equal(r.ran, true);
  assert.equal(r.pass, false);
  assert.match(r.output, /boom/);
});
