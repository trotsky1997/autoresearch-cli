import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { after, test } from "node:test";

import { commitKeep, revertExceptAuto } from "../core/git.ts";
import { cleanup, dirtyFile, fileContains, git, makeRepo } from "./helpers/fixtures.mjs";

const repos = [];
function repo(opts) {
  const d = makeRepo(opts);
  repos.push(d);
  return d;
}
after(() => repos.forEach(cleanup));

test("commitKeep stages and commits, returning a short sha", () => {
  const dir = repo();
  dirtyFile(dir);
  const r = commitKeep(dir, "my change", { status: "keep", total_ms: 100 });
  assert.equal(r.committed, true);
  assert.match(r.sha, /^[0-9a-f]{7}$/);
  // commit message carries the structured trailer
  const body = git(dir, ["log", "-1", "--pretty=%B"]);
  assert.match(body, /my change/);
  assert.match(body, /Result:.*"total_ms":100/);
});

test("commitKeep reports a clean tree as nothing to commit", () => {
  const dir = repo();
  git(dir, ["add", "-A"]); // absorb the untracked fixture files
  git(dir, ["commit", "-qm", "fixture"]);
  const r = commitKeep(dir, "noop", { status: "keep" });
  assert.equal(r.committed, false);
  assert.equal(r.sha, null);
  assert.match(r.message, /nothing to commit/i);
});

test("revertExceptAuto drops code changes", () => {
  const dir = repo();
  dirtyFile(dir, "work.txt", "BADCHANGE\n");
  const r = revertExceptAuto(dir);
  assert.equal(r.ok, true);
  assert.equal(fileContains(dir, "work.txt", "BADCHANGE"), false);
});

test("revertExceptAuto preserves uncommitted .auto/ files", () => {
  const dir = repo();
  // an uncommitted .auto file must survive a revert
  const sessionFile = path.join(dir, ".auto", "ideas.md");
  fs.writeFileSync(sessionFile, "promising idea\n");
  dirtyFile(dir, "work.txt", "BADCHANGE\n");

  const r = revertExceptAuto(dir);
  assert.equal(r.ok, true);
  assert.equal(fileContains(dir, "work.txt", "BADCHANGE"), false);
  assert.equal(fs.existsSync(sessionFile), true, ".auto/ideas.md must survive the revert");
  assert.match(fs.readFileSync(sessionFile, "utf8"), /promising idea/);
});
