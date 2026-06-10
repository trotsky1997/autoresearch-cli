/**
 * Command handlers for the three contract subcommands: init, run, log.
 *
 * Each enforces the invariants the agent cannot be trusted to uphold itself:
 *  - init: intent is persisted structurally; a changed target opens a new
 *          segment and resets the baseline.
 *  - run:  numbers come only from real execution via the measure contract;
 *          checks run automatically and are excluded from the primary metric.
 *  - log:  keep -> commit, otherwise revert (preserving .auto/); a failed
 *          checks gate forbids keep; confidence and bookkeeping are automatic.
 */

import * as fs from "node:fs";

import { commitKeep, revertExceptAuto } from "./git.ts";
import { parseMetricLines, metricsToObject } from "./metrics.ts";
import { runChecks, runMeasure } from "./runner.ts";
import {
  appendLog,
  filePath,
  loadState,
  logExists,
  resolveWorkDir,
  type SessionState,
} from "./session.ts";
import { computeConfidence } from "./stats.ts";

export interface CommandResult {
  ok: boolean;
  /** Machine-readable payload for the agent. */
  data: Record<string, unknown>;
  /** Human-readable lines for the transcript. */
  text: string;
}

const CHECKS_RUN_PATH = ".auto/.last-checks.json";

// --- init -----------------------------------------------------------------

export interface InitArgs {
  name: string;
  metricName: string;
  metricUnit?: string;
  direction?: "lower" | "higher";
}

export function cmdInit(cwd: string, args: InitArgs): CommandResult {
  const workDir = resolveWorkDir(cwd);
  const existed = logExists(workDir);
  const prev = existed ? loadState(cwd) : null;

  const entry = {
    type: "config" as const,
    name: args.name,
    metricName: args.metricName,
    metricUnit: args.metricUnit ?? "",
    bestDirection: args.direction ?? "lower",
  };
  appendLog(workDir, entry);

  const state = loadState(cwd);
  const reinit = existed && (prev?.results.length ?? 0) > 0;
  return {
    ok: true,
    data: {
      action: "init",
      reinitialized: reinit,
      segment: state.currentSegment,
      metricName: state.metricName,
      metricUnit: state.metricUnit,
      direction: state.bestDirection,
    },
    text: reinit
      ? `Re-initialized session "${args.name}" — new segment ${state.currentSegment}, baseline reset. Metric: ${state.metricName} (${state.bestDirection}).`
      : `Initialized session "${args.name}". Metric: ${state.metricName} (${state.bestDirection}). Run baseline next.`,
  };
}

// --- run -------------------------------------------------------------------

export interface RunArgs {
  timeoutSeconds?: number;
  checksTimeoutSeconds?: number;
}

export function cmdRun(cwd: string, args: RunArgs): CommandResult {
  const workDir = resolveWorkDir(cwd);
  const state = loadState(cwd);

  if (!logExists(workDir)) {
    return { ok: false, data: { error: "not_initialized" }, text: "Run `autoresearch init` before measuring." };
  }
  if (state.maxIterations !== null && state.segmentRunCount >= state.maxIterations) {
    return {
      ok: false,
      data: { error: "max_iterations", maxIterations: state.maxIterations },
      text: `Reached maxIterations (${state.maxIterations}) for this segment. Stop or re-init with a new target.`,
    };
  }

  const measure = runMeasure(workDir, args.timeoutSeconds ?? 600);
  const metrics = parseMetricLines(measure.stdout + "\n" + measure.stderr);
  const primary = metrics.get(state.metricName) ?? null;
  const benchPassed = measure.exitCode === 0 && !measure.timedOut;

  let checks = { ran: false, pass: true, durationMs: 0, output: "", describe: "(none)" };
  if (benchPassed) {
    checks = runChecks(workDir, args.checksTimeoutSeconds ?? 300);
  }

  // Persist the checks verdict so a subsequent `log keep` can be gated even
  // though the CLI keeps no in-memory state between invocations.
  try {
    fs.writeFileSync(
      `${workDir}/${CHECKS_RUN_PATH}`,
      JSON.stringify({ ran: checks.ran, pass: checks.pass }),
    );
  } catch {
    /* best effort */
  }

  const lines: string[] = [];
  lines.push(
    benchPassed
      ? `✅ Benchmark passed via ${measure.resolution.describe} (${(measure.durationMs / 1000).toFixed(1)}s)`
      : measure.timedOut
        ? `⏱️ Benchmark TIMED OUT via ${measure.resolution.describe}`
        : `❌ Benchmark failed (exit ${measure.exitCode}) via ${measure.resolution.describe}`,
  );
  if (primary !== null) lines.push(`Primary ${state.metricName} = ${primary}${state.metricUnit}`);
  else lines.push(`⚠️ No METRIC ${state.metricName}= line found in output.`);
  if (state.bestMetric !== null) lines.push(`Current best: ${state.bestMetric}${state.metricUnit}`);
  if (checks.ran) {
    lines.push(checks.pass ? `✅ Checks passed (${checks.describe})` : `❌ Checks FAILED (${checks.describe}) — log as checks_failed`);
    if (!checks.pass && checks.output) lines.push(checks.output);
  }
  const tail = (measure.stdout + measure.stderr).split("\n").slice(-10).join("\n");
  if (tail.trim()) lines.push("--- output tail ---", tail);

  return {
    ok: benchPassed && (!checks.ran || checks.pass),
    data: {
      action: "run",
      benchPassed,
      timedOut: measure.timedOut,
      exitCode: measure.exitCode,
      durationMs: measure.durationMs,
      measureSource: measure.resolution.source,
      primary,
      metrics: metricsToObject(metrics),
      checks: { ran: checks.ran, pass: checks.pass, durationMs: checks.durationMs },
      currentBest: state.bestMetric,
    },
    text: lines.join("\n"),
  };
}

// --- log -------------------------------------------------------------------

export interface LogArgs {
  metric: number;
  status: "keep" | "discard" | "crash" | "checks_failed";
  description: string;
  metrics?: Record<string, number>;
  asi?: Record<string, unknown>;
  force?: boolean;
}

function readChecksVerdict(workDir: string): { ran: boolean; pass: boolean } {
  try {
    const v = JSON.parse(fs.readFileSync(`${workDir}/${CHECKS_RUN_PATH}`, "utf8"));
    return { ran: !!v.ran, pass: v.pass !== false };
  } catch {
    return { ran: false, pass: true };
  }
}

export function cmdLog(cwd: string, args: LogArgs): CommandResult {
  const workDir = resolveWorkDir(cwd);
  const state = loadState(cwd);

  if (!logExists(workDir)) {
    return { ok: false, data: { error: "not_initialized" }, text: "Run `autoresearch init` before logging." };
  }

  // Gate: cannot keep when the last checks run failed.
  const verdict = readChecksVerdict(workDir);
  if (args.status === "keep" && verdict.ran && !verdict.pass) {
    return {
      ok: false,
      data: { error: "checks_failed_cannot_keep" },
      text: "Checks failed on the last run — you cannot keep this result. Use status 'checks_failed'.",
    };
  }

  // Secondary-metric stickiness: once tracked, all must be provided.
  const tracked = state.secondaryMetrics.map((m) => m.name);
  const provided = args.metrics ?? {};
  const missing = tracked.filter((n) => !(n in provided));
  if (missing.length > 0 && !args.force) {
    return {
      ok: false,
      data: { error: "missing_secondary_metrics", missing },
      text: `Missing secondary metrics: ${missing.join(", ")}. Provide them or pass force.`,
    };
  }

  const runNumber = state.results.length + 1;
  const isKeep = args.status === "keep";

  // Git side effect first so the recorded commit sha is canonical.
  let commitSha = "";
  let gitMsg = "";
  if (isKeep) {
    const trailer: Record<string, unknown> = { status: args.status, [state.metricName]: args.metric, ...provided };
    const res = commitKeep(workDir, args.description, trailer);
    commitSha = res.sha ?? "";
    gitMsg = res.committed ? `committed — ${res.message}` : res.message;
  } else {
    const res = revertExceptAuto(workDir);
    gitMsg = res.message;
  }

  // Recompute confidence including this run.
  const projected = [
    ...state.results.map((r) => ({ metric: r.metric, status: r.status, segment: r.segment })),
    { metric: args.metric, status: args.status, segment: state.currentSegment },
  ];
  const confidence = computeConfidence(projected, state.currentSegment, state.bestDirection);

  const entry: Record<string, unknown> = {
    run: runNumber,
    commit: commitSha,
    metric: args.metric,
    metrics: provided,
    status: args.status,
    description: args.description,
    timestamp: Date.now(),
    segment: state.currentSegment,
    confidence,
  };
  if (args.asi && Object.keys(args.asi).length > 0) entry.asi = args.asi;
  appendLog(workDir, entry);

  const after = loadState(cwd);
  const lines = [
    `Logged run #${runNumber} (${args.status}): ${state.metricName}=${args.metric}${state.metricUnit}`,
    `📝 Git: ${gitMsg}`,
    `Best: ${after.bestMetric ?? "—"}${state.metricUnit}` + (confidence !== null ? ` | confidence ${confidence.toFixed(2)}×` : ""),
  ];
  if (after.maxIterations !== null && after.segmentRunCount >= after.maxIterations) {
    lines.push(`⛔ Reached maxIterations (${after.maxIterations}) — stop the loop.`);
  }

  return {
    ok: true,
    data: {
      action: "log",
      run: runNumber,
      status: args.status,
      commit: commitSha,
      best: after.bestMetric,
      confidence,
      maxReached: after.maxIterations !== null && after.segmentRunCount >= after.maxIterations,
    },
    text: lines.join("\n"),
  };
}

export type { SessionState };
