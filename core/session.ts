/**
 * Session state: reconstruct the live experiment state from `.auto/log.jsonl`
 * on every CLI invocation (the JSONL is the single source of truth — the
 * standalone CLI holds no in-memory state between calls), plus config reading
 * and the measure/checks contract probe.
 */

import * as fs from "node:fs";
import * as path from "node:path";

import {
  reconstructJsonlState,
  hasAutoresearchConfigHeader,
  type ReconstructedJsonlState,
} from "./jsonl.ts";
import {
  sessionFilePath,
  ensureParentDir,
  AUTO_DIR,
  type SessionFileKind,
} from "./paths.ts";
import { computeConfidence, findBaselineMetric, findBestMetric } from "./stats.ts";

export interface SessionConfig {
  maxIterations?: number;
  workingDir?: string;
}

/** Read `.auto/config.json` (or legacy) from the directory it physically lives in. */
export function readConfig(cwd: string): SessionConfig {
  const p = sessionFilePath(cwd, "config");
  if (!fs.existsSync(p)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Resolve the effective working directory. `workingDir` in config may redirect
 * all file/git/exec operations elsewhere; the config file itself always lives
 * under the invocation cwd.
 */
export function resolveWorkDir(cwd: string): string {
  const cfg = readConfig(cwd);
  if (!cfg.workingDir) return cwd;
  const resolved = path.isAbsolute(cfg.workingDir) ? cfg.workingDir : path.join(cwd, cfg.workingDir);
  if (!fs.existsSync(resolved)) {
    throw new Error(`config.workingDir does not exist: ${resolved}`);
  }
  return resolved;
}

export interface SessionState extends ReconstructedJsonlState {
  /** Best metric in the current segment (null until a keep exists). */
  bestMetric: number | null;
  /** Baseline metric for the current segment. */
  baseline: number | null;
  /** Confidence of best improvement vs noise floor (null < 3 runs). */
  confidence: number | null;
  /** Max experiments per segment from config, or null for unlimited. */
  maxIterations: number | null;
  /** Number of runs recorded in the current segment. */
  segmentRunCount: number;
}

/** Path helper bound to a work dir. */
export function filePath(workDir: string, kind: SessionFileKind): string {
  return sessionFilePath(workDir, kind);
}

export function logExists(workDir: string): boolean {
  const p = sessionFilePath(workDir, "log");
  if (!fs.existsSync(p)) return false;
  try {
    return hasAutoresearchConfigHeader(fs.readFileSync(p, "utf8"));
  } catch {
    return false;
  }
}

/** Reconstruct the full session state from disk. */
export function loadState(cwd: string): SessionState {
  const workDir = resolveWorkDir(cwd);
  const logPath = sessionFilePath(workDir, "log");
  const content = fs.existsSync(logPath) ? fs.readFileSync(logPath, "utf8") : "";
  const base = reconstructJsonlState(content);

  const segmentRuns = base.results.filter((r) => r.segment === base.currentSegment);
  const cfg = readConfig(cwd);

  return {
    ...base,
    bestMetric: findBestMetric(base.results, base.currentSegment, base.bestDirection),
    baseline: findBaselineMetric(base.results, base.currentSegment),
    confidence: computeConfidence(base.results, base.currentSegment, base.bestDirection),
    maxIterations: typeof cfg.maxIterations === "number" ? cfg.maxIterations : null,
    segmentRunCount: segmentRuns.length,
  };
}

/** Append one JSON line to the session log, creating the file/dir as needed. */
export function appendLog(workDir: string, entry: Record<string, unknown>): void {
  const p = sessionFilePath(workDir, "log");
  ensureParentDir(p);
  fs.appendFileSync(p, JSON.stringify(entry) + "\n");
}

export { AUTO_DIR };
