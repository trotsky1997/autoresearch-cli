/**
 * Build the publishable bundle. Source stays TypeScript; this emits a single
 * self-contained dist/autoresearch.js (with the vendored core inlined) plus a
 * node shebang, so the npm package ships plain JS — Node refuses to type-strip
 * files under node_modules, so shipping raw .ts is not an option.
 */
import { build } from "esbuild";
import { chmodSync } from "node:fs";

const outfile = "dist/autoresearch.js";

await build({
  entryPoints: ["autoresearch.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node18",
  outfile,
  banner: { js: "#!/usr/bin/env node" },
  // Keep node built-ins external (they are, by default for platform:node).
  logLevel: "info",
});

chmodSync(outfile, 0o755);
console.log(`built ${outfile}`);
