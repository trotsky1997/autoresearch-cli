/**
 * Parse structured METRIC lines from benchmark output.
 *
 * Format: `METRIC name=value` (one per line, anywhere in output)
 *   METRIC total_µs=15200
 *   METRIC compile_µs=4200
 *
 * Names: word chars, dots, µ (rejects `=` and other specials).
 * Values: finite numbers (rejects Infinity, NaN, hex).
 * Duplicate names: last occurrence wins.
 * Returns a Map preserving first-occurrence insertion order per key.
 *
 * Ported verbatim from the pi extension.
 */

const METRIC_LINE_PREFIX = "METRIC";

/** Metric names that could cause prototype pollution if used as object keys. */
const DENIED_METRIC_NAMES = new Set(["__proto__", "constructor", "prototype"]);

export function parseMetricLines(output: string): Map<string, number> {
  const metrics = new Map<string, number>();
  const regex = new RegExp(`^${METRIC_LINE_PREFIX}\\s+([\\w.µ]+)=(\\S+)\\s*$`, "gm");
  let match: RegExpExecArray | null;
  while ((match = regex.exec(output)) !== null) {
    const name = match[1];
    if (DENIED_METRIC_NAMES.has(name)) continue;
    const value = Number(match[2]);
    if (Number.isFinite(value)) metrics.set(name, value);
  }
  return metrics;
}

/** Convert a parsed metric map to a plain object of secondary metrics. */
export function metricsToObject(metrics: Map<string, number>, exclude?: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [name, value] of metrics) {
    if (name === exclude) continue;
    out[name] = value;
  }
  return out;
}

/** Infer a display unit from a metric name suffix. */
export function inferMetricUnit(name: string): string {
  if (name.endsWith("µs")) return "µs";
  if (name.endsWith("_ms")) return "ms";
  if (name.endsWith("_s") || name.endsWith("_sec")) return "s";
  if (name.endsWith("_kb")) return "kb";
  if (name.endsWith("_mb")) return "mb";
  return "";
}
