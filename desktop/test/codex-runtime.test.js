import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  CODEX_RUNTIME_VERSION,
  resolveCodexExecutable
} from "../main/codex-runtime.js";

test("source runtime resolves only the exact pinned platform package and executable", () => {
  const rootPackagePath = path.resolve("node_modules/@openai/codex/package.json");
  const platformPackagePath = path.resolve("node_modules/@openai/codex-win32-x64/package.json");
  const expectedExecutable = path.resolve(
    "node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe"
  );
  const requireCalls = [];
  const result = resolveCodexExecutable({
    platform: "win32",
    arch: "x64",
    requireFactory: (fromPath) => {
      requireCalls.push(fromPath);
      return {
        resolve(specifier) {
          if (specifier === "@openai/codex/package.json") return rootPackagePath;
          if (specifier === "@openai/codex-win32-x64/package.json") return platformPackagePath;
          throw new Error("unexpected package");
        }
      };
    },
    readFile: (filePath) => JSON.stringify({
      version: filePath === rootPackagePath
        ? CODEX_RUNTIME_VERSION
        : `${CODEX_RUNTIME_VERSION}-win32-x64`
    }),
    exists: (filePath) => filePath === expectedExecutable
  });

  assert.deepEqual(requireCalls, [new URL("../main/codex-runtime.js", import.meta.url).href, rootPackagePath]);
  assert.deepEqual(result, {
    executablePath: expectedExecutable,
    version: CODEX_RUNTIME_VERSION,
    packageName: "@openai/codex-win32-x64",
    triple: "x86_64-pc-windows-msvc"
  });
  assert.equal(Object.isFrozen(result), true);
});

test("packaged runtime uses only the fixed resource path and rejects missing targets", () => {
  const resourcesPath = path.resolve("packaged-resources");
  const expectedExecutable = path.join(resourcesPath, "codex", "codex");
  const result = resolveCodexExecutable({
    packaged: true,
    resourcesPath,
    platform: "darwin",
    arch: "arm64",
    exists: (filePath) => filePath === expectedExecutable
  });

  assert.equal(result.executablePath, expectedExecutable);
  assert.throws(
    () => resolveCodexExecutable({
      packaged: true,
      resourcesPath,
      platform: "darwin",
      arch: "arm64",
      exists: () => false
    }),
    (error) => error.code === "codex_runtime_missing" && !error.message.includes(resourcesPath)
  );
  assert.throws(
    () => resolveCodexExecutable({ platform: "linux", arch: "ia32" }),
    (error) => error.code === "codex_runtime_unsupported"
  );
});

test("source runtime rejects version drift and a missing executable", () => {
  const rootPackagePath = path.resolve("node_modules/@openai/codex/package.json");
  const platformPackagePath = path.resolve("node_modules/@openai/codex-linux-x64/package.json");
  const requireFactory = () => ({
    resolve(specifier) {
      return specifier === "@openai/codex/package.json" ? rootPackagePath : platformPackagePath;
    }
  });

  assert.throws(
    () => resolveCodexExecutable({
      platform: "linux",
      arch: "x64",
      requireFactory,
      readFile: () => JSON.stringify({ version: "0.0.0" }),
      exists: () => true
    }),
    (error) => error.code === "codex_runtime_version_mismatch"
  );
  assert.throws(
    () => resolveCodexExecutable({
      platform: "linux",
      arch: "x64",
      requireFactory,
      readFile: (filePath) => JSON.stringify({
        version: filePath === rootPackagePath
          ? CODEX_RUNTIME_VERSION
          : `${CODEX_RUNTIME_VERSION}-linux-x64`
      }),
      exists: () => false
    }),
    (error) => error.code === "codex_runtime_missing"
  );
});
