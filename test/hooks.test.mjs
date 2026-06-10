import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, test } from "node:test";

import { cleanup, makeRepo } from "./helpers/fixtures.mjs";

const ENTRY = path.resolve(import.meta.dirname, "..", "autoresearch.ts");

const repos = [];
function repo(opts) {
  const d = makeRepo(opts);
  repos.push(d);
  return d;
}
after(() => repos.forEach(cleanup));

/** Invoke the real binary as the hooks do, capturing parsed stdout JSON. */
function runCli(dir, args) {
  const out = execFileSync("node", ["--experimental-strip-types", ENTRY, ...args], {
    cwd: dir,
    encoding: "utf8",
  });
  return out;
}

function hookJson(dir, event) {
  const out = runCli(dir, ["hook", event, "--cwd", dir]);
  return JSON.parse(out.trim() || "{}");
}

function seedSession(dir) {
  runCli(dir, ["init", "--name", "demo", "--metric", "total_ms", "--unit", "ms"]);
  runCli(dir, ["run"]);
  runCli(dir, ["log", "--metric", "100", "--status", "keep", "--desc", "baseline", "--metrics", '{"mem_mb":50}']);
}

test("stop hook is a no-op outside an autoresearch session", () => {
  const dir = repo();
  const j = hookJson(dir, "stop");
  assert.deepEqual(j, {}); // no decision -> stop allowed
});

test("stop hook blocks and pushes the next iteration in an active session", () => {
  const dir = repo();
  seedSession(dir);
  const j = hookJson(dir, "stop");
  assert.equal(j.decision, "block");
  assert.match(j.reason, /next iteration/i);
  assert.match(j.reason, /autoresearch run/);
});

test("stop hook allows stopping once .auto/.done exists", () => {
  const dir = repo();
  seedSession(dir);
  fs.writeFileSync(path.join(dir, ".auto", ".done"), "");
  const j = hookJson(dir, "stop");
  assert.equal(j.decision, undefined);
  assert.match(j.systemMessage, /done sentinel/i);
});

test("stop hook honors maxIterations from config", () => {
  const dir = repo();
  seedSession(dir); // 1 run logged
  fs.writeFileSync(path.join(dir, ".auto", "config.json"), JSON.stringify({ maxIterations: 1 }));
  const j = hookJson(dir, "stop");
  assert.equal(j.decision, undefined);
  assert.match(j.systemMessage, /maxIterations/i);
});

test("stop hook caps runaway loops after MAX_AUTORESUME_TURNS", () => {
  const dir = repo();
  seedSession(dir);
  // Drive the turn counter to the cap (20).
  let last;
  for (let i = 0; i < 21; i++) last = hookJson(dir, "stop");
  assert.equal(last.decision, undefined);
  assert.match(last.systemMessage, /cap/i);
});

test("sessionstart injects prompt pointer + state as additionalContext", () => {
  const dir = repo();
  seedSession(dir);
  const j = hookJson(dir, "sessionstart");
  assert.equal(j.hookSpecificOutput.hookEventName, "SessionStart");
  const ctx = j.hookSpecificOutput.additionalContext;
  assert.match(ctx, /Autoresearch session active/);
  assert.match(ctx, /prompt\.md/);
  assert.match(ctx, /total_ms/);
});

test("sessionstart resets the per-session turn counter", () => {
  const dir = repo();
  seedSession(dir);
  // push the counter up
  for (let i = 0; i < 5; i++) hookJson(dir, "stop");
  const loopState = path.join(dir, ".auto", ".loop-state.json");
  assert.equal(JSON.parse(fs.readFileSync(loopState, "utf8")).turns, 5);
  hookJson(dir, "sessionstart");
  assert.equal(JSON.parse(fs.readFileSync(loopState, "utf8")).turns, 0);
});

test("sessionstart is silent outside an autoresearch session", () => {
  const dir = repo();
  const out = runCli(dir, ["hook", "sessionstart", "--cwd", dir]);
  assert.equal(out.trim(), "");
});

test("precompact is an explicit no-op", () => {
  const dir = repo();
  seedSession(dir);
  const j = hookJson(dir, "precompact");
  assert.deepEqual(j, {});
});
