/**
 * Claude Code lifecycle hooks — the loop's backstops (hooks-own).
 *
 * These fill the gaps between iterations, where no agent is in scope:
 *  - stop:         block the turn from ending so the agent keeps looping
 *                  (the real mechanism behind NEVER STOP), unless the agent
 *                  signalled done, maxIterations is hit, or the turn cap is hit.
 *  - sessionstart: inject a pointer to prompt.md + a state summary so a fresh,
 *                  amnesiac agent instance can resume the relay.
 *  - precompact:   no-op guard — state already lives on disk; this exists so
 *                  the wiring is explicit and future state-flushing can hook in.
 *
 * Each hook is invoked as `autoresearch hook <event>` by a thin shell wrapper
 * configured in .claude/settings.json. Output follows Claude Code's hook JSON
 * contract on stdout (exit 0).
 */

import * as fs from "node:fs";

import { filePath, loadState, logExists, resolveWorkDir } from "../core/session.ts";

/** Turn cap — mirrors the extension's MAX_AUTORESUME_TURNS. */
const MAX_AUTORESUME_TURNS = 20;

/** Sentinel the agent writes (touch) when it judges the work delivered. */
const DONE_SENTINEL = ".auto/.done";
const LOOP_STATE = ".auto/.loop-state.json";

const GUARDRAIL =
  "Always measure via `autoresearch run` — never report a metric you did not measure.";

interface LoopState {
  turns: number;
}

function readLoopState(workDir: string): LoopState {
  try {
    const v = JSON.parse(fs.readFileSync(`${workDir}/${LOOP_STATE}`, "utf8"));
    return { turns: typeof v.turns === "number" ? v.turns : 0 };
  } catch {
    return { turns: 0 };
  }
}

function writeLoopState(workDir: string, state: LoopState): void {
  try {
    fs.writeFileSync(`${workDir}/${LOOP_STATE}`, JSON.stringify(state));
  } catch {
    /* best effort */
  }
}

function isDone(workDir: string): boolean {
  return fs.existsSync(`${workDir}/${DONE_SENTINEL}`);
}

/** Emit a Claude Code hook JSON object on stdout and exit 0. */
function emitHook(obj: Record<string, unknown>): void {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function resumeMessage(state: ReturnType<typeof loadState>): string {
  return [
    "Run the next iteration now.",
    "Read the persisted autoresearch state, pick the most promising hypothesis,",
    "then `autoresearch run` and `autoresearch log`.",
    `Current best: ${state.bestMetric ?? "—"}${state.metricUnit} (${state.metricName}, ${state.bestDirection}).`,
    GUARDRAIL,
    "When the goal is clearly met or ideas are exhausted, stop by creating .auto/.done and then finalize.",
  ].join(" ");
}

/**
 * Stop hook: decide whether to let the turn end or force another iteration.
 */
function hookStop(cwd: string): void {
  let workDir: string;
  try {
    workDir = resolveWorkDir(cwd);
  } catch {
    emitHook({}); // not an autoresearch dir — allow stop
    return;
  }

  // Not an active autoresearch session → allow the stop.
  if (!logExists(workDir)) {
    emitHook({});
    return;
  }

  // Agent signalled completion → allow the stop (and clear the counter).
  if (isDone(workDir)) {
    writeLoopState(workDir, { turns: 0 });
    emitHook({ systemMessage: "Autoresearch: done sentinel present — loop ending." });
    return;
  }

  const state = loadState(cwd);

  // Objective stop: maxIterations reached for the segment.
  if (state.maxIterations !== null && state.segmentRunCount >= state.maxIterations) {
    emitHook({ systemMessage: `Autoresearch: maxIterations (${state.maxIterations}) reached — loop ending.` });
    return;
  }

  // Turn cap backstop against runaway loops.
  const loop = readLoopState(workDir);
  if (loop.turns >= MAX_AUTORESUME_TURNS) {
    emitHook({
      systemMessage: `Autoresearch: auto-resume cap (${MAX_AUTORESUME_TURNS}) reached — pausing loop. Re-invoke to continue.`,
    });
    return;
  }

  // Otherwise: block the stop and push the next iteration.
  writeLoopState(workDir, { turns: loop.turns + 1 });
  emitHook({ decision: "block", reason: resumeMessage(state) });
}

/**
 * SessionStart hook: inject a pointer to the rules file + a state summary as
 * context so a fresh instance can pick up the relay. stdout text on exit 0 is
 * surfaced to the model.
 */
function hookSessionStart(cwd: string): void {
  let workDir: string;
  try {
    workDir = resolveWorkDir(cwd);
  } catch {
    return;
  }
  if (!logExists(workDir)) return;

  // A new top-level session resets the per-session turn counter.
  writeLoopState(workDir, { turns: 0 });

  const state = loadState(cwd);
  const promptPath = filePath(workDir, "prompt");
  const lines = [
    "## Autoresearch session active",
    `Read ${promptPath} for the objective, scope, constraints, and what's been tried.`,
    `Metric: ${state.metricName} (${state.metricUnit || "no unit"}, ${state.bestDirection} is better).`,
    `Baseline: ${state.baseline ?? "—"} | Best: ${state.bestMetric ?? "—"} | Runs: ${state.results.length}.`,
    "Loop: pick a hypothesis, `autoresearch run`, `autoresearch log`. Never report an unmeasured metric.",
    "Create .auto/.done when the goal is met, then finalize.",
  ];

  emitHook({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: lines.join("\n"),
    },
  });
}

/** PreCompact hook: state is already on disk; nothing to flush. Explicit no-op. */
function hookPreCompact(_cwd: string): void {
  emitHook({});
}

export function runHookCommand(event: string | undefined, cwd: string): void {
  switch (event) {
    case "stop":
      hookStop(cwd);
      break;
    case "sessionstart":
      hookSessionStart(cwd);
      break;
    case "precompact":
      hookPreCompact(cwd);
      break;
    default:
      process.stderr.write("Usage: autoresearch hook <stop|sessionstart|precompact>\n");
      process.exitCode = 2;
  }
}
