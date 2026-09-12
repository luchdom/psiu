import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

export const CODEX_RUNTIME_VERSION = "0.144.5";

const TARGETS = Object.freeze({
  "linux-x64": Object.freeze({ packageName: "@openai/codex-linux-x64", triple: "x86_64-unknown-linux-musl" }),
  "linux-arm64": Object.freeze({ packageName: "@openai/codex-linux-arm64", triple: "aarch64-unknown-linux-musl" }),
  "darwin-x64": Object.freeze({ packageName: "@openai/codex-darwin-x64", triple: "x86_64-apple-darwin" }),
  "darwin-arm64": Object.freeze({ packageName: "@openai/codex-darwin-arm64", triple: "aarch64-apple-darwin" }),
  "win32-x64": Object.freeze({ packageName: "@openai/codex-win32-x64", triple: "x86_64-pc-windows-msvc" }),
  "win32-arm64": Object.freeze({ packageName: "@openai/codex-win32-arm64", triple: "aarch64-pc-windows-msvc" })
});

export class CodexRuntimeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CodexRuntimeError";
    this.code = code;
  }
}

export function resolveCodexExecutable({
  packaged = false,
  resourcesPath = process.resourcesPath,
  platform = process.platform,
  arch = process.arch,
  exists = existsSync,
  readFile = readFileSync,
  requireFactory = createRequire
} = {}) {
  const target = TARGETS[`${platform}-${arch}`];
  if (!target) {
    throw new CodexRuntimeError(
      "codex_runtime_unsupported",
      `ChatGPT assistance is not available on ${platform}-${arch}.`
    );
  }
  const executableName = platform === "win32" ? "codex.exe" : "codex";

  if (packaged) {
    const executablePath = path.join(resourcesPath, "codex", executableName);
    if (!exists(executablePath)) {
      throw new CodexRuntimeError(
        "codex_runtime_missing",
        "The packaged Codex runtime is missing. Reinstall Meeting Transcriber."
      );
    }
    return Object.freeze({ executablePath, version: CODEX_RUNTIME_VERSION, ...target });
  }

  let codexPackagePath;
  let platformPackagePath;
  try {
    const rootRequire = requireFactory(import.meta.url);
    codexPackagePath = rootRequire.resolve("@openai/codex/package.json");
    const codexRequire = requireFactory(codexPackagePath);
    platformPackagePath = codexRequire.resolve(`${target.packageName}/package.json`);
  } catch {
    throw new CodexRuntimeError(
      "codex_runtime_missing",
      "The pinned Codex runtime is not installed. Run pnpm install and try again."
    );
  }

  let rootMetadata;
  let platformMetadata;
  try {
    rootMetadata = JSON.parse(readFile(codexPackagePath, "utf8"));
    platformMetadata = JSON.parse(readFile(platformPackagePath, "utf8"));
  } catch {
    throw new CodexRuntimeError(
      "codex_runtime_invalid",
      "The pinned Codex runtime metadata is invalid. Reinstall dependencies."
    );
  }
  if (rootMetadata.version !== CODEX_RUNTIME_VERSION
    || platformMetadata.version !== `${CODEX_RUNTIME_VERSION}-${platform}-${arch}`) {
    throw new CodexRuntimeError(
      "codex_runtime_version_mismatch",
      "The installed Codex runtime does not match this Meeting Transcriber build."
    );
  }

  const executablePath = path.join(
    path.dirname(platformPackagePath),
    "vendor",
    target.triple,
    "bin",
    executableName
  );
  if (!exists(executablePath)) {
    throw new CodexRuntimeError(
      "codex_runtime_missing",
      "The pinned Codex executable is missing. Reinstall dependencies."
    );
  }
  return Object.freeze({ executablePath, version: CODEX_RUNTIME_VERSION, ...target });
}
