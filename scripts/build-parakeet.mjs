import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, renameSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (process.platform === "darwin" && process.arch === "arm64") {
  const packageRoot = path.join(root, "native", "fluidaudio-helper");
  const product = "meeting-transcriber-parakeet";
  const result = spawnSync("swift", [
    "build", "--package-path", packageRoot, "--configuration", "release", "--product", product,
    "--disable-automatic-resolution"
  ], { cwd: root, stdio: "inherit", shell: false, timeout: 20 * 60_000 });
  if (result.error || result.status !== 0) throw new Error("The native Parakeet helper build failed.");
  const destination = path.join(root, "build", "sidecar", "meeting-transcriber-sidecar");
  mkdirSync(destination, { recursive: true });
  const executable = path.join(destination, product);
  // Replace the inode so a running helper and macOS's code-signature cache retain their old file.
  const stagedExecutable = path.join(destination, `.${product}-${process.pid}`);
  copyFileSync(path.join(packageRoot, ".build", "release", product), stagedExecutable);
  chmodSync(stagedExecutable, 0o755);
  renameSync(stagedExecutable, executable);
  copyFileSync(
    path.join(packageRoot, ".build", "checkouts", "FluidAudio", "LICENSE"),
    path.join(destination, "FluidAudio-LICENSE.txt")
  );
  chmodSync(path.join(destination, "FluidAudio-LICENSE.txt"), 0o644);
  chmodSync(executable, 0o755);
  const probe = spawnSync(executable, ["--probe"], { encoding: "utf8", timeout: 10_000, shell: false });
  if (probe.error || probe.status !== 0 || JSON.parse(probe.stdout).protocol !== 1) {
    throw new Error("The native Parakeet helper probe failed.");
  }
  process.stdout.write("Native Parakeet helper ready.\n");
}
