/**
 * Benchmark runner — the measurement contract. Numbers come only from actual
 * execution, never from the agent. Resolves the measure command (just recipe
 * first, then `.auto/measure.sh`), times wall-clock, parses METRIC lines, and
 * runs the checks contract (just check / .auto/checks.sh) whose duration is
 * deliberately excluded from the primary metric.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";

import { sessionFilePath } from "./paths.ts";

export type MeasureSource = "just" | "script";
export type ChecksSource = "just" | "script" | "none";

export interface MeasureResolution {
  source: MeasureSource;
  /** Argv to execute (file + args). */
  argv: string[];
  describe: string;
}

export interface ChecksResolution {
  source: ChecksSource;
  argv: string[] | null;
  describe: string;
}

/** Does the justfile expose a recipe with the given name? */
export function hasJustRecipe(workDir: string, recipe: string): boolean {
  const hasJustfile =
    fs.existsSync(`${workDir}/justfile`) ||
    fs.existsSync(`${workDir}/Justfile`) ||
    fs.existsSync(`${workDir}/.justfile`);
  if (!hasJustfile) return false;
  const r = spawnSync("just", ["--summary"], { cwd: workDir, encoding: "utf8", timeout: 5000 });
  if (r.status !== 0 || !r.stdout) return false;
  return r.stdout.split(/\s+/).includes(recipe);
}

/**
 * Resolve the measurement command. Contract: prefer `just measure`; fall back
 * to the `.auto/measure.sh` script. Throws if neither exists — the agent must
 * not be allowed to "measure" via an arbitrary command.
 */
export function resolveMeasure(workDir: string): MeasureResolution {
  if (hasJustRecipe(workDir, "measure")) {
    return { source: "just", argv: ["just", "measure"], describe: "just measure" };
  }
  const script = sessionFilePath(workDir, "measure");
  if (fs.existsSync(script)) {
    return { source: "script", argv: ["bash", script], describe: script };
  }
  throw new Error(
    "No measurement contract found. Provide a `measure` recipe in a justfile or a .auto/measure.sh script.",
  );
}

/** Resolve the optional checks command (just check, then .auto/checks.sh). */
export function resolveChecks(workDir: string): ChecksResolution {
  if (hasJustRecipe(workDir, "check")) {
    return { source: "just", argv: ["just", "check"], describe: "just check" };
  }
  const script = sessionFilePath(workDir, "checks");
  if (fs.existsSync(script)) {
    return { source: "script", argv: ["bash", script], describe: script };
  }
  return { source: "none", argv: null, describe: "(none)" };
}

export interface RunOutcome {
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  stdout: string;
  stderr: string;
}

function execTimed(argv: string[], workDir: string, timeoutMs: number): RunOutcome {
  const t0 = Date.now();
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd: workDir,
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    killSignal: "SIGTERM",
  });
  return {
    exitCode: r.status,
    timedOut: r.signal === "SIGTERM" || (!!r.error && /ETIMEDOUT/.test(String(r.error))),
    durationMs: Date.now() - t0,
    stdout: r.stdout ?? "",
    stderr: r.stderr ?? (r.error ? r.error.message : ""),
  };
}

/** Run the measurement. Timing is wall-clock around the measure command only. */
export function runMeasure(workDir: string, timeoutSeconds: number): RunOutcome & { resolution: MeasureResolution } {
  const resolution = resolveMeasure(workDir);
  const outcome = execTimed(resolution.argv, workDir, timeoutSeconds * 1000);
  return { ...outcome, resolution };
}

export interface ChecksOutcome {
  ran: boolean;
  pass: boolean;
  durationMs: number;
  output: string;
  describe: string;
}

/**
 * Run the checks contract after a passing benchmark. Its wall-clock time is
 * reported separately and never folded into the primary metric.
 */
export function runChecks(workDir: string, timeoutSeconds: number): ChecksOutcome {
  const resolution = resolveChecks(workDir);
  if (resolution.source === "none" || !resolution.argv) {
    return { ran: false, pass: true, durationMs: 0, output: "", describe: resolution.describe };
  }
  const outcome = execTimed(resolution.argv, workDir, timeoutSeconds * 1000);
  const combined = (outcome.stdout + outcome.stderr).split("\n").slice(-80).join("\n");
  return {
    ran: true,
    pass: outcome.exitCode === 0 && !outcome.timedOut,
    durationMs: outcome.durationMs,
    output: combined,
    describe: resolution.describe,
  };
}
