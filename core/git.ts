/**
 * Git operations for the experiment loop — framework-free port of the commit /
 * revert logic from the pi extension. Uses node:child_process in place of
 * pi.exec. Commands and exclude globs are byte-for-byte the same so behavior
 * matches the extension.
 */

import { spawnSync } from "node:child_process";

import { AUTO_DIR } from "./paths.ts";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

function exec(file: string, args: string[], cwd: string, timeout = 10_000): ExecResult {
  const r = spawnSync(file, args, { cwd, timeout, encoding: "utf8" });
  return {
    code: r.status ?? (r.error ? 1 : 0),
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? r.error.message : ""),
  };
}

export interface CommitResult {
  committed: boolean;
  /** Canonical short sha from HEAD after commit, or null. */
  sha: string | null;
  message: string;
}

/**
 * Stage everything and commit on `keep`. The metric trailer is embedded as a
 * `Result: {json}` block so commits are self-describing.
 */
export function commitKeep(
  cwd: string,
  description: string,
  trailer: Record<string, unknown>,
): CommitResult {
  const commitMsg = `${description}\n\nResult: ${JSON.stringify(trailer)}`;

  const add = exec("git", ["add", "-A"], cwd);
  if (add.code !== 0) {
    return { committed: false, sha: null, message: `git add failed (exit ${add.code}): ${add.stderr.slice(0, 200)}` };
  }

  // Nothing staged → nothing to commit (clean working tree).
  const diff = exec("git", ["diff", "--cached", "--quiet"], cwd);
  if (diff.code === 0) {
    return { committed: false, sha: null, message: "nothing to commit (working tree clean)" };
  }

  const commit = exec("git", ["commit", "-m", commitMsg], cwd);
  const out = (commit.stdout + commit.stderr).trim();
  if (commit.code !== 0) {
    return { committed: false, sha: null, message: `git commit failed (exit ${commit.code}): ${out.slice(0, 200)}` };
  }

  const sha = exec("git", ["rev-parse", "--short=7", "HEAD"], cwd, 5000);
  const firstLine = out.split("\n")[0] || "";
  return {
    committed: true,
    sha: sha.code === 0 ? sha.stdout.trim() : null,
    message: firstLine,
  };
}

/**
 * Revert all code changes on discard/crash/checks_failed, preserving the
 * `.auto/` session directory and legacy `autoresearch.*` files so the agent's
 * externalized memory survives the rollback.
 */
export function revertExceptAuto(cwd: string): { ok: boolean; message: string } {
  const script = `
    git checkout -- . ':(exclude,glob)**/${AUTO_DIR}' ':(exclude,glob)**/${AUTO_DIR}/**' ':(exclude,glob)**/autoresearch.*' ':(exclude,glob)**/autoresearch.*/**'
    git clean -fd -e '${AUTO_DIR}' -e '**/${AUTO_DIR}/**' -e 'autoresearch.*' -e '**/autoresearch.*/**' 2>/dev/null
  `;
  const r = exec("bash", ["-c", script], cwd);
  // git checkout returns nonzero when there is nothing to revert; treat the
  // clean step as best-effort. Surface only a hard bash failure.
  if (r.code !== 0 && r.stderr && !/did not match any file|pathspec/i.test(r.stderr)) {
    return { ok: false, message: r.stderr.slice(0, 200) };
  }
  return { ok: true, message: "reverted changes — autoresearch files preserved" };
}
