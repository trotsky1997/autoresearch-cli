/**
 * Test fixtures: spin up a throwaway git repo with a `.auto/` session so the
 * side-effectful modules (commands, session, git, runner, hooks) can be
 * exercised against real files and real git.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";

export function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

/**
 * Create a temp git repo. Options:
 *  - measure: string body for .auto/measure.sh (METRIC lines). null = none.
 *  - checks:  string body for .auto/checks.sh. null = none.
 *  - justfile: string body for a justfile. null = none.
 *  - trackedFile: name of an initial committed file (default "work.txt").
 */
export function makeRepo(opts = {}) {
  const {
    measure = "#!/bin/bash\necho METRIC total_ms=100\necho METRIC mem_mb=50\n",
    checks = null,
    justfile = null,
    trackedFile = "work.txt",
  } = opts;

  const dir = fs.mkdtempSync(path.join(tmpdir(), "ar-fixture-"));
  git(dir, ["init", "-q"]);
  git(dir, ["config", "user.email", "test@test"]);
  git(dir, ["config", "user.name", "test"]);
  git(dir, ["checkout", "-q", "-b", "main"]);

  fs.writeFileSync(path.join(dir, trackedFile), "base\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "init"]);

  fs.mkdirSync(path.join(dir, ".auto"), { recursive: true });
  if (measure !== null) {
    const p = path.join(dir, ".auto", "measure.sh");
    fs.writeFileSync(p, measure);
    fs.chmodSync(p, 0o755);
  }
  if (checks !== null) {
    const p = path.join(dir, ".auto", "checks.sh");
    fs.writeFileSync(p, checks);
    fs.chmodSync(p, 0o755);
  }
  if (justfile !== null) {
    fs.writeFileSync(path.join(dir, "justfile"), justfile);
  }

  return dir;
}

export function cleanup(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Read .auto/log.jsonl as parsed entries. */
export function readLog(dir) {
  const p = path.join(dir, ".auto", "log.jsonl");
  if (!fs.existsSync(p)) return [];
  return fs
    .readFileSync(p, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
}

/** Append a line to the tracked file (an uncommitted code change). */
export function dirtyFile(dir, file = "work.txt", text = "change\n") {
  fs.appendFileSync(path.join(dir, file), text);
}

export function fileContains(dir, file, needle) {
  const p = path.join(dir, file);
  return fs.existsSync(p) && fs.readFileSync(p, "utf8").includes(needle);
}
