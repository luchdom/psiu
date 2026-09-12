import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { CODEX_RUNTIME_VERSION, resolveCodexExecutable } from "../desktop/main/codex-runtime.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const runtime = resolveCodexExecutable({
  platform: process.platform,
  arch: process.arch,
  requireFactory: createRequire
});
const executableName = process.platform === "win32" ? "codex.exe" : "codex";
const outputDirectory = path.join(repositoryRoot, "build", "codex-runtime");
const outputPath = path.join(outputDirectory, executableName);
mkdirSync(outputDirectory, { recursive: true });
for (const staleExecutable of ["codex", "codex.exe"]) {
  rmSync(path.join(outputDirectory, staleExecutable), { force: true });
}
copyFileSync(runtime.executablePath, outputPath);
if (process.platform !== "win32") chmodSync(outputPath, 0o755);

const digest = createHash("sha256").update(readFileSync(outputPath)).digest("hex");
const manifest = {
  schemaVersion: 1,
  name: "@openai/codex",
  version: CODEX_RUNTIME_VERSION,
  target: `${process.platform}-${process.arch}`,
  executable: executableName,
  sha256: digest
};
writeFileSync(
  path.join(outputDirectory, "runtime-manifest.json"),
  `${JSON.stringify(manifest, null, 2)}\n`,
  "utf8"
);
process.stdout.write(`Prepared pinned Codex runtime ${CODEX_RUNTIME_VERSION} for ${manifest.target}.\n`);
