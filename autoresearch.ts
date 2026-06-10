#!/usr/bin/env -S node --experimental-strip-types
/**
 * autoresearch — standalone contract CLI for the autonomous experiment loop.
 *
 * The agent shells out to these subcommands; each enforces an invariant the
 * agent cannot be trusted to uphold alone. The loop itself lives in the agent,
 * not here — this binary only provides the contract and (via `hook`) the
 * lifecycle backstops for Claude Code.
 *
 *   autoresearch init  --name N --metric M [--unit U] [--direction lower|higher]
 *   autoresearch run   [--timeout S] [--checks-timeout S]
 *   autoresearch log   --metric N --status S --desc D [--metrics '{...}'] [--asi '{...}'] [--force]
 *   autoresearch hook  <stop|sessionstart|precompact>
 *
 * Add --json to any command to emit the machine payload instead of text.
 */

import { cmdInit, cmdLog, cmdRun } from "./core/commands.ts";
import { runHookCommand } from "./hooks/index.ts";

interface ParsedArgs {
  _: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const _: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      _.push(a);
    }
  }
  return { _, flags };
}

function str(v: string | boolean | undefined, name: string): string {
  if (typeof v !== "string") throw new Error(`Missing required --${name}`);
  return v;
}

function num(v: string | boolean | undefined, name: string): number {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${name} must be a number`);
  return n;
}

function json(v: string | boolean | undefined): Record<string, unknown> | undefined {
  if (typeof v !== "string") return undefined;
  try {
    const parsed = JSON.parse(v);
    return parsed && typeof parsed === "object" ? parsed : undefined;
  } catch {
    throw new Error(`Invalid JSON: ${v}`);
  }
}

function emit(result: { ok: boolean; data: Record<string, unknown>; text: string }, asJson: boolean): void {
  if (asJson) process.stdout.write(JSON.stringify(result.data) + "\n");
  else process.stdout.write(result.text + "\n");
  if (!result.ok) process.exitCode = 1;
}

function main(): void {
  const { _, flags } = parseArgs(process.argv.slice(2));
  const cmd = _[0];
  const cwd = typeof flags.cwd === "string" ? flags.cwd : process.cwd();
  const asJson = flags.json === true;

  switch (cmd) {
    case "init":
      emit(
        cmdInit(cwd, {
          name: str(flags.name, "name"),
          metricName: str(flags.metric, "metric"),
          metricUnit: typeof flags.unit === "string" ? flags.unit : undefined,
          direction: flags.direction === "higher" ? "higher" : "lower",
        }),
        asJson,
      );
      break;

    case "run":
      emit(
        cmdRun(cwd, {
          timeoutSeconds: flags.timeout !== undefined ? num(flags.timeout, "timeout") : undefined,
          checksTimeoutSeconds: flags["checks-timeout"] !== undefined ? num(flags["checks-timeout"], "checks-timeout") : undefined,
        }),
        asJson,
      );
      break;

    case "log":
      emit(
        cmdLog(cwd, {
          metric: num(flags.metric, "metric"),
          status: str(flags.status, "status") as "keep" | "discard" | "crash" | "checks_failed",
          description: str(flags.desc, "desc"),
          metrics: json(flags.metrics),
          asi: json(flags.asi),
          force: flags.force === true,
        }),
        asJson,
      );
      break;

    case "hook":
      runHookCommand(_[1], cwd);
      break;

    default:
      process.stderr.write(
        "Usage: autoresearch <init|run|log|hook> [flags]\n" +
          "  init --name N --metric M [--unit U] [--direction lower|higher]\n" +
          "  run  [--timeout S] [--checks-timeout S]\n" +
          "  log  --metric N --status keep|discard|crash|checks_failed --desc D [--metrics JSON] [--asi JSON] [--force]\n" +
          "  hook stop|sessionstart|precompact\n" +
          "Add --json for machine output.\n",
      );
      process.exitCode = 2;
  }
}

try {
  main();
} catch (e) {
  process.stderr.write(`autoresearch: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exitCode = 1;
}
