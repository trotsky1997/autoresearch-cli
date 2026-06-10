/**
 * Pure statistics for the experiment loop — confidence scoring and metric
 * comparison. Ported verbatim from the pi extension so the standalone CLI
 * produces identical numbers.
 */

export type Direction = "lower" | "higher";

export interface RunRecord {
  metric: number;
  status: "keep" | "discard" | "crash" | "checks_failed";
  segment: number;
}

/** Is `current` a better metric than `best` under the given direction? */
export function isBetter(current: number, best: number, direction: Direction): boolean {
  return direction === "lower" ? current < best : current > best;
}

/** Median of a numeric array (returns 0 for empty arrays). */
export function sortedMedian(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

/** Results in the given segment only. */
export function currentResults<T extends { segment: number }>(results: T[], segment: number): T[] {
  return results.filter((r) => r.segment === segment);
}

/** Baseline = the first run recorded in the segment (null if none). */
export function findBaselineMetric(results: RunRecord[], segment: number): number | null {
  const cur = currentResults(results, segment);
  return cur.length > 0 ? cur[0].metric : null;
}

/** Best kept metric in the segment, or current best across all results. */
export function findBestMetric(results: RunRecord[], segment: number, direction: Direction): number | null {
  let best: number | null = null;
  for (const r of currentResults(results, segment)) {
    if (r.status !== "keep" || !(r.metric > 0)) continue;
    if (best === null || isBetter(r.metric, best, direction)) best = r.metric;
  }
  return best;
}

/**
 * Confidence score for the best improvement vs. session noise floor.
 *
 * Uses Median Absolute Deviation (MAD) of all metric values in the segment as a
 * robust noise estimator. Returns `|best_delta| / MAD`. Null when there are
 * fewer than 3 data points or MAD is 0 (no measurable noise).
 */
export function computeConfidence(
  results: RunRecord[],
  segment: number,
  direction: Direction,
): number | null {
  const cur = currentResults(results, segment).filter((r) => r.metric > 0);
  if (cur.length < 3) return null;

  const values = cur.map((r) => r.metric);
  const median = sortedMedian(values);
  const deviations = values.map((v) => Math.abs(v - median));
  const mad = sortedMedian(deviations);
  if (mad === 0) return null;

  const baseline = findBaselineMetric(results, segment);
  if (baseline === null) return null;

  let bestKept: number | null = null;
  for (const r of cur) {
    if (r.status === "keep" && r.metric > 0) {
      if (bestKept === null || isBetter(r.metric, bestKept, direction)) bestKept = r.metric;
    }
  }
  if (bestKept === null || bestKept === baseline) return null;

  return Math.abs(bestKept - baseline) / mad;
}
