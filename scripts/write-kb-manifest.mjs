#!/usr/bin/env node
// Writes kb-commands.manifest.json from the kb command registry in the build output.
// Run `pnpm run kb:manifest` after adding or changing a kb command; tests/unit/kb/command-manifest.spec.ts
// fails while the checked-in file is out of date.
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const { kbCommandManifest } = createRequire(import.meta.url)(join(root, "dist/src/kb/index.js"));
const target = join(root, "kb-commands.manifest.json");
writeFileSync(target, `${JSON.stringify(kbCommandManifest(), null, 2)}\n`);
console.log(`[kb-manifest] wrote ${target}`);
