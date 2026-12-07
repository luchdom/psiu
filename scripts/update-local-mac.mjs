import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { build } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const dist = path.join(root, "dist");
const installDir = path.join(dist, "menu-bar-update", "mac-arm64");
const bundleName = `${build.productName}.app`;
const installedApp = path.join(installDir, bundleName);
const bundleRequirement = `identifier "${build.appId}"`;

function read(command, args) {
  return execFileSync(command, args, { cwd: root, encoding: "utf8" });
}

function run(command, args) {
  execFileSync(command, args, { cwd: root, stdio: "inherit" });
}

function chooseIdentity() {
  const output = read("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]);
  const identities = [...output.matchAll(/^\s*\d+\)\s+([A-F0-9]{40})\s+"(Apple Development|Developer ID Application):/gm)];
  if (identities.length === 0) {
    throw new Error("Xcode needs an Apple Development or Developer ID Application certificate with its private key on this Mac.");
  }
  const requested = process.env.PSIU_MAC_SIGNING_IDENTITY?.trim().toUpperCase();
  const identity = requested ? identities.find(([, hash]) => hash === requested) : identities[0];
  if (!identity || (!requested && identities.length > 1)) {
    throw new Error("Set PSIU_MAC_SIGNING_IDENTITY to the Keychain fingerprint of the Apple identity used to sign psiu.");
  }
  return { hash: identity[1], type: identity[2] === "Apple Development" ? "development" : "distribution" };
}

function requireClosed() {
  const processes = read("/bin/ps", ["-axo", "comm="]).split("\n");
  if (processes.some((processPath) => processPath.trim().startsWith(`${installedApp}/`))) {
    throw new Error("Quit the installed psiu before updating it.");
  }
}

function verifySignature(app, requirement) {
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "--test-requirement", `=${requirement}`, app]);
}

function designatedRequirement(app) {
  // codesign writes its signature description to stderr.
  const result = spawnSync("/usr/bin/codesign", ["-d", "-r-", app], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error("Could not read the installed app's code-signing requirement.");
  }
  const output = `${result.stdout}\n${result.stderr}`;
  const requirement = /^designated => (.+)$/m.exec(output)?.[1];
  if (requirement) return requirement;
  if (/^# designated => cdhash /m.test(output)) return null;
  throw new Error("The installed app has no recognizable code-signing requirement.");
}

async function signLocalBundle(app, identity) {
  // Use the signer already bundled with the pinned Electron builder.
  const require = createRequire(import.meta.url);
  const builderRequire = createRequire(require.resolve("electron-builder"));
  const appBuilderRequire = createRequire(builderRequire.resolve("app-builder-lib"));
  const { signAsync } = appBuilderRequire("@electron/osx-sign");
  const ignore = build.mac.signIgnore.map((pattern) => new RegExp(pattern));
  await signAsync({
    app,
    identity: identity.hash,
    type: identity.type,
    platform: "darwin",
    preAutoEntitlements: false,
    preEmbedProvisioningProfile: false,
    gatekeeperAssess: false,
    ignore: (file) => ignore.some((pattern) => pattern.test(file)),
    optionsForFile: (file) => ({
      entitlements: path.join(root, file === app ? build.mac.entitlements : build.mac.entitlementsInherit),
      hardenedRuntime: build.mac.hardenedRuntime,
      timestamp: identity.type === "development" ? "none" : undefined
    })
  });
}

function install(candidate, stagingDir) {
  requireClosed();
  if (existsSync(installedApp)) {
    const exchangeScript = path.join(stagingDir, "exchange.swift");
    writeFileSync(exchangeScript, `
import Darwin

let paths = CommandLine.arguments
if renamex_np(paths[1], paths[2], UInt32(RENAME_SWAP)) != 0 {
  perror("Could not exchange the staged and installed app bundles")
  exit(1)
}
`);
    // Exchange atomically so an interruption cannot leave the install path empty.
    const backupDir = mkdtempSync(path.join(installDir, ".psiu-previous-"));
    const backup = path.join(backupDir, bundleName);
    const candidateInode = statSync(candidate, { bigint: true }).ino;
    renameSync(candidate, backup);
    try {
      requireClosed();
      run("/usr/bin/swift", [exchangeScript, backup, installedApp]);
    } catch (error) {
      if (statSync(backup, { bigint: true, throwIfNoEntry: false })?.ino === candidateInode) {
        renameSync(backup, candidate);
        rmdirSync(backupDir);
      }
      throw error;
    }
  } else {
    renameSync(candidate, installedApp);
  }
  console.log(`Updated ${installedApp}`);
}

async function update(identity) {
  run(process.execPath, [path.join(root, "scripts", "verify-distribution.mjs")]);
  const stagingDir = mkdtempSync(path.join(dist, ".psiu-mac-stage-"));
  try {
    const configPath = path.join(stagingDir, "builder.json");
    writeFileSync(configPath, JSON.stringify({
      ...build,
      directories: { output: stagingDir },
      mac: { ...build.mac, identity: null, notarize: false }
    }));
    run(path.join(root, "node_modules", ".bin", "electron-builder"), [
      "--dir", "--mac", "--arm64", "--publish", "never", "--config", configPath
    ]);
    const candidate = path.join(stagingDir, "mac-arm64", bundleName);
    await signLocalBundle(candidate, identity);
    verifySignature(candidate, `anchor apple generic and ${bundleRequirement}`);
    if (existsSync(installedApp)) {
      verifySignature(installedApp, bundleRequirement);
      const previousRequirement = designatedRequirement(installedApp);
      if (previousRequirement) verifySignature(candidate, previousRequirement);
    }
    run(process.execPath, [path.join(root, "scripts", "verify-distribution.mjs"), "--packaged", stagingDir]);
    install(candidate, stagingDir);
  } finally {
    rmSync(stagingDir, { recursive: true, force: true });
  }
}

async function main() {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("The local psiu update command runs on Apple Silicon macOS.");
  }
  const identity = chooseIdentity();
  requireClosed();
  if (process.argv[2] === "--locked") {
    await update(identity);
    return;
  }

  mkdirSync(installDir, { recursive: true });
  const result = spawnSync("/usr/bin/lockf", [
    "-k", "-t", "0", path.join(installDir, ".psiu-update.lock"),
    process.execPath, fileURLToPath(import.meta.url), "--locked"
  ], { cwd: root, stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status === 75) throw new Error("Another psiu update is running.");
  process.exitCode = result.status ?? 1;
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
