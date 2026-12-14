#!/usr/bin/env node
// Installs the CLI the interview eval drives (tests/eval/interview-kb/cli-pin.json) into
// .eval-cli/ and checks its npm integrity hash. The eval runs the published CLI as a black box
// because this branch's own source has no `kb` command.
//
//   node scripts/install-eval-cli.mjs           install if missing or a different version
//   node scripts/install-eval-cli.mjs --force   reinstall
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const pin = JSON.parse(readFileSync(join(root, "tests/eval/interview-kb/cli-pin.json"), "utf8"));
const installDir = join(root, ".eval-cli");
const packageDir = join(installDir, "node_modules", ...pin.package.split("/"));
const lockPath = join(installDir, "package-lock.json");

function installedIntegrity() {
  if (!existsSync(lockPath) || !existsSync(join(packageDir, "package.json"))) return null;
  const lock = JSON.parse(readFileSync(lockPath, "utf8"));
  const entry = lock.packages?.[`node_modules/${pin.package}`];
  const version = JSON.parse(readFileSync(join(packageDir, "package.json"), "utf8")).version;
  return version === pin.version ? (entry?.integrity ?? null) : null;
}

const force = process.argv.includes("--force");
if (!force && installedIntegrity() === pin.integrity) {
  console.log(`[eval-cli] ${pin.package}@${pin.version} already installed in .eval-cli/`);
  process.exit(0);
}

rmSync(installDir, { recursive: true, force: true });
mkdirSync(installDir, { recursive: true });
writeFileSync(
  join(installDir, "package.json"),
  `${JSON.stringify({ name: "dataparade-eval-cli", private: true, dependencies: { [pin.package]: pin.version } }, null, 2)}\n`,
);
execFileSync("npm", ["install", "--no-audit", "--no-fund", "--ignore-scripts", "--save-exact"], { cwd: installDir, stdio: "inherit" });

const integrity = installedIntegrity();
if (integrity !== pin.integrity) {
  rmSync(installDir, { recursive: true, force: true });
  console.error(`[eval-cli] integrity mismatch for ${pin.package}@${pin.version}: expected ${pin.integrity}, got ${integrity}`);
  process.exit(1);
}
console.log(`[eval-cli] installed ${pin.package}@${pin.version} (${integrity})`);
