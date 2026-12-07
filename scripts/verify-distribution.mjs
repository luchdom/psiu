import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { packagedResourceRelativePaths } from "./packaged-resource-layout.mjs";
import { CODEX_RUNTIME_VERSION } from "../desktop/main/codex-runtime.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const executableName = process.platform === "win32"
  ? "meeting-transcriber-sidecar.exe"
  : "meeting-transcriber-sidecar";
const sidecarDirectory = path.join(repositoryRoot, "build", "sidecar", "meeting-transcriber-sidecar");
const codexExecutableName = process.platform === "win32" ? "codex.exe" : "codex";
const codexDirectory = path.join(repositoryRoot, "build", "codex-runtime");
const codexExecutable = path.join(codexDirectory, codexExecutableName);
const codexManifest = path.join(codexDirectory, "runtime-manifest.json");
const expected = [
  path.join(sidecarDirectory, executableName),
  path.join(repositoryRoot, "build", "compliance", "runtime-inventory.json"),
  path.join(repositoryRoot, "build", "compliance", "SBOM.cdx.json"),
  path.join(repositoryRoot, "THIRD_PARTY_NOTICES.md"),
  codexExecutable,
  codexManifest
];
for (const candidate of expected) {
  if (!existsSync(candidate)) throw new Error(`Missing distribution input: ${path.basename(candidate)}`);
}
const inventory = JSON.parse(readFileSync(expected[1], "utf8"));
const bom = JSON.parse(readFileSync(expected[2], "utf8"));
verifyInventory(inventory, sidecarDirectory);
verifyNativeRuntime(sidecarDirectory);
verifyBom(bom, inventory);
verifyCodexRuntime(codexExecutable, codexManifest);
const probe = spawnSync(expected[0], ["--setup-probe"], {
  cwd: repositoryRoot,
  encoding: "utf8",
  env: {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    PYTHONHOME: "ignored-by-standalone-smoke",
    PYTHONPATH: "ignored-by-standalone-smoke"
  },
  timeout: 60_000,
  windowsHide: true,
  shell: false
});
if (probe.status !== 0 || !probe.stdout.includes("__MEETING_TRANSCRIBER_SETUP_V1__")) {
  throw new Error("The standalone runtime probe failed.");
}
const packagedIndex = process.argv.indexOf("--packaged", 2);
if (packagedIndex !== -1) {
  verifyPackagedResources(path.resolve(repositoryRoot, process.argv[packagedIndex + 1] ?? "dist"));
}
process.stdout.write("Standalone transcription and pinned ChatGPT runtimes, SBOM, and notices verified.\n");

function verifyPackagedResources(distributionRoot) {
  if (!existsSync(distributionRoot)) throw new Error("The packaged app output is missing.");
  const packageMetadata = JSON.parse(
    readFileSync(path.join(repositoryRoot, "package.json"), "utf8")
  );
  const relativePaths = packagedResourceRelativePaths({
    platform: process.platform,
    arch: process.arch,
    productName: packageMetadata.build?.productName,
    executableName
  });
  const packagedSidecar = path.join(distributionRoot, ...relativePaths.sidecar.split("/"));
  const packagedSbom = path.join(distributionRoot, ...relativePaths.sbom.split("/"));
  const packagedCodex = path.join(distributionRoot, ...relativePaths.codex.split("/"));
  const packagedCodexManifest = path.join(
    distributionRoot,
    ...relativePaths.codexManifest.split("/")
  );
  const unexpectedCodexModuleDirectory = path.join(
    distributionRoot,
    ...relativePaths.resourceRoot.split("/"),
    "app.asar.unpacked",
    "node_modules",
    "@openai"
  );
  if (
    !isPlainFileUnder(distributionRoot, packagedSidecar)
    || !isPlainFileUnder(distributionRoot, packagedSbom)
    || !isPlainFileUnder(distributionRoot, packagedCodex)
    || !isPlainFileUnder(distributionRoot, packagedCodexManifest)
  ) {
    throw new Error("The packaged app is missing a required runtime or SBOM.");
  }
  if (existsSync(unexpectedCodexModuleDirectory)) {
    throw new Error("The packaged app contains an unexpected duplicate Codex npm runtime.");
  }
  const packagedProbe = spawnSync(packagedSidecar, ["--setup-probe"], {
    cwd: path.dirname(packagedSidecar),
    encoding: "utf8",
    env: { PATH: "", SystemRoot: process.env.SystemRoot },
    timeout: 60_000,
    windowsHide: true,
    shell: false
  });
  if (packagedProbe.status !== 0 || !packagedProbe.stdout.includes("__MEETING_TRANSCRIBER_SETUP_V1__")) {
    throw new Error("The packaged standalone runtime probe failed.");
  }
  verifyBom(JSON.parse(readFileSync(packagedSbom, "utf8")), inventory);
  verifyCodexRuntime(packagedCodex, packagedCodexManifest);
  verifyNativeRuntime(path.dirname(packagedSidecar));
}

function verifyNativeRuntime(runtimeRoot) {
  if (inventory.target.platform !== "darwin" || inventory.target.arch !== "arm64") return;
  const library = inventory.packagedRuntime.nativeLibraries?.find(({ name }) => name === "FluidAudio");
  const executable = path.join(runtimeRoot, "meeting-transcriber-parakeet");
  if (!library || library.evidencePath !== "meeting-transcriber-parakeet"
    || library.license !== "Apache-2.0"
    || !isPlainFileUnder(runtimeRoot, executable)
    || !isPlainFileUnder(runtimeRoot, path.join(runtimeRoot, "FluidAudio-LICENSE.txt"))) {
    throw new Error("The Apple Silicon distribution is missing its native Parakeet runtime or license.");
  }
  const probe = spawnSync(executable, ["--probe"], {
    encoding: "utf8", timeout: 10_000, shell: false
  });
  if (probe.status !== 0 || JSON.parse(probe.stdout).protocol !== 1) {
    throw new Error("The native Parakeet runtime probe failed.");
  }
}

function verifyCodexRuntime(executablePath, manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const digest = createHash("sha256").update(readFileSync(executablePath)).digest("hex");
  if (manifest?.schemaVersion !== 1
    || manifest?.name !== "@openai/codex"
    || manifest?.version !== CODEX_RUNTIME_VERSION
    || manifest?.target !== `${process.platform}-${process.arch}`
    || manifest?.executable !== codexExecutableName
    || manifest?.sha256 !== digest) {
    throw new Error("The pinned Codex runtime manifest is invalid.");
  }
  const versionProbe = spawnSync(executablePath, ["--version"], {
    cwd: path.dirname(executablePath),
    encoding: "utf8",
    env: {
      PATH: process.env.PATH ?? "",
      SystemRoot: process.env.SystemRoot,
      HOME: process.env.HOME,
      USERPROFILE: process.env.USERPROFILE
    },
    timeout: 10_000,
    windowsHide: true,
    shell: false
  });
  if (versionProbe.status !== 0
    || versionProbe.stdout.trim() !== `codex-cli ${CODEX_RUNTIME_VERSION}`) {
    throw new Error("The pinned Codex runtime version probe failed.");
  }
}

function verifyInventory(value, runtimeRoot) {
  if (
    value?.schemaVersion !== 1
    || value?.inventoryKind !== "observed-packaged-runtime"
    || !Array.isArray(value.packagedRuntime?.pythonPackages)
    || value.packagedRuntime.pythonPackages.length === 0
  ) {
    throw new Error("The packaged runtime inventory is missing or invalid.");
  }
  const cpython = value.packagedRuntime.cpython;
  if (cpython?.name !== "CPython" || !/^3\.12\.\d+$/.test(cpython.version)) {
    throw new Error("The packaged runtime inventory is missing CPython 3.12.");
  }
  const evidencePath = path.resolve(runtimeRoot, cpython.evidencePath ?? "");
  const relativeEvidencePath = path.relative(runtimeRoot, evidencePath);
  if (
    !relativeEvidencePath
    || relativeEvidencePath.startsWith("..")
    || path.isAbsolute(relativeEvidencePath)
    || !existsSync(evidencePath)
  ) {
    throw new Error("The packaged runtime inventory has invalid CPython evidence.");
  }
  const runtimeNames = new Set(
    value.packagedRuntime.pythonPackages.map(({ canonicalName }) => canonicalName)
  );
  const buildNames = new Set(
    (value.buildEnvironment?.tools ?? []).map(({ canonicalName }) => canonicalName)
  );
  if (runtimeNames.has("pyinstaller") || !buildNames.has("pyinstaller")) {
    throw new Error("The packaged runtime inventory does not separate PyInstaller build tooling.");
  }
}

function verifyBom(value, sourceInventory) {
  if (value?.bomFormat !== "CycloneDX" || value?.specVersion !== "1.6" || !value.components?.length) {
    throw new Error("The release SBOM is missing or invalid.");
  }
  const applicationRef = value.metadata?.component?.["bom-ref"];
  const applicationDependency = value.dependencies?.find(({ ref }) => ref === applicationRef);
  const requiredReferences = new Set(applicationDependency?.dependsOn ?? []);
  const cpythonReference = `pkg:generic/cpython@${sourceInventory.packagedRuntime.cpython.version}`;
  if (!requiredReferences.has(cpythonReference)) {
    throw new Error("The release SBOM does not identify embedded CPython as required runtime.");
  }
  const codexReference = `pkg:npm/%40openai/codex@${CODEX_RUNTIME_VERSION}`;
  if (!requiredReferences.has(codexReference)) {
    throw new Error("The release SBOM does not identify the pinned Codex executable as required runtime.");
  }
  for (const library of sourceInventory.packagedRuntime.nativeLibraries ?? []) {
    if (!requiredReferences.has(`pkg:generic/${library.name}@${library.version}`)) {
      throw new Error("The release SBOM does not identify a bundled native library.");
    }
  }
  const buildToolNames = new Set(
    (value.metadata?.tools?.components ?? []).map(({ name }) => normalizeName(name))
  );
  if (!buildToolNames.has("pyinstaller")) {
    throw new Error("The release SBOM does not identify PyInstaller as build tooling.");
  }
  const forbiddenRequiredNames = new Set(
    (sourceInventory.buildEnvironment?.tools ?? []).map(({ canonicalName }) => canonicalName)
  );
  for (const component of value.components) {
    if (component.scope === "required" && forbiddenRequiredNames.has(normalizeName(component.name))) {
      throw new Error(`Build tool is incorrectly required at runtime: ${component.name}.`);
    }
  }
}

function normalizeName(value) {
  return String(value).toLowerCase().replace(/[._]+/g, "-");
}

function isPlainFileUnder(root, candidate) {
  try {
    const rootMetadata = lstatSync(root);
    if (!rootMetadata.isDirectory() || rootMetadata.isSymbolicLink()) return false;
    const relative = path.relative(root, candidate);
    if (!relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
      return false;
    }
    const components = relative.split(path.sep);
    let current = root;
    for (const [index, component] of components.entries()) {
      current = path.join(current, component);
      const metadata = lstatSync(current);
      if (metadata.isSymbolicLink()) return false;
      if (index === components.length - 1) return metadata.isFile();
      if (!metadata.isDirectory()) return false;
    }
    return false;
  } catch {
    return false;
  }
}
