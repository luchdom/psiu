import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const MAX_PROTOCOL_LINE_BYTES = 1_048_576;

const ALLOWED_METHODS = new Set([
  "account/read",
  "account/login/start",
  "account/login/cancel",
  "account/logout",
  "model/list",
  "thread/start",
  "turn/start",
  "turn/interrupt"
]);

const CORE_ENVIRONMENT_KEYS = new Set([
  "APPDATA",
  "COMSPEC",
  "DBUS_SESSION_BUS_ADDRESS",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "LANG",
  "LC_ALL",
  "LOCALAPPDATA",
  "PATH",
  "PATHEXT",
  "PROGRAMDATA",
  "SHELL",
  "SYSTEMROOT",
  "TEMP",
  "TMP",
  "TMPDIR",
  "USER",
  "USERPROFILE",
  "WINDIR",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_RUNTIME_DIR"
]);

export const CODEX_DISABLED_FEATURES = Object.freeze([
  "apps",
  "artifact",
  "auth_elicitation",
  "browser_use",
  "browser_use_external",
  "browser_use_full_cdp_access",
  "code_mode",
  "code_mode_host",
  "code_mode_only",
  "computer_use",
  "default_mode_request_user_input",
  "deferred_executor",
  "enable_fanout",
  "enable_mcp_apps",
  "fast_mode",
  "goals",
  "guardian_approval",
  "hooks",
  "image_generation",
  "in_app_browser",
  "memories",
  "mentions_v2",
  "multi_agent",
  "multi_agent_v2",
  "network_proxy",
  "plugins",
  "plugin_sharing",
  "personality",
  "realtime_conversation",
  "remote_compaction_v2",
  "remote_plugin",
  "request_permissions_tool",
  "shell_snapshot",
  "shell_tool",
  "skill_mcp_dependency_install",
  "standalone_web_search",
  "tool_call_mcp_elicitation",
  "tool_suggest",
  "unified_exec",
  "workspace_dependencies"
]);

export const CODEX_APP_SERVER_ARGS = Object.freeze([
  "app-server",
  "--stdio",
  "--strict-config",
  "-c", 'forced_login_method="chatgpt"',
  "-c", 'model_provider="openai"',
  "-c", 'cli_auth_credentials_store="keyring"',
  "-c", "check_for_update_on_startup=false",
  "-c", 'web_search="disabled"',
  "-c", "tools.web_search=false",
  "-c", "memories.use_memories=false",
  "-c", "memories.generate_memories=false",
  "-c", "mcp_servers={}",
  "-c", "notify=[]",
  "-c", 'shell_environment_policy.inherit="none"',
  "-c", "shell_environment_policy.ignore_default_excludes=false",
  "-c", "analytics.enabled=false",
  ...CODEX_DISABLED_FEATURES.flatMap((feature) => ["--disable", feature])
]);

export class CodexAppServerError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.name = "CodexAppServerError";
    this.code = code;
    this.retryable = retryable;
  }
}

export class CodexAppServerClient extends EventEmitter {
  constructor({
    executablePath,
    codexHome,
    workspacePath,
    clientVersion,
    runtimeVersion,
    spawnProcess = spawn,
    fileSystem = fs,
    environment = process.env,
    requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  } = {}) {
    super();
    if (typeof executablePath !== "string" || !path.isAbsolute(executablePath)) {
      throw new TypeError("The Codex executable path must be absolute.");
    }
    if (typeof codexHome !== "string" || !path.isAbsolute(codexHome)) {
      throw new TypeError("The Codex state path must be absolute.");
    }
    if (typeof workspacePath !== "string" || !path.isAbsolute(workspacePath)) {
      throw new TypeError("The Codex workspace path must be absolute.");
    }
    if (typeof clientVersion !== "string" || clientVersion.length === 0
      || typeof runtimeVersion !== "string" || runtimeVersion.length === 0) {
      throw new TypeError("The Codex client and runtime versions are required.");
    }
    if (typeof spawnProcess !== "function"
      || typeof fileSystem?.mkdir !== "function"
      || !Number.isSafeInteger(requestTimeoutMs)
      || requestTimeoutMs <= 0) {
      throw new TypeError("The Codex app-server dependencies are invalid.");
    }

    this.executablePath = executablePath;
    this.codexHome = codexHome;
    this.workspacePath = workspacePath;
    this.clientVersion = clientVersion;
    this.runtimeVersion = runtimeVersion;
    this.spawnProcess = spawnProcess;
    this.fileSystem = fileSystem;
    this.environment = environment;
    this.requestTimeoutMs = requestTimeoutMs;
    this.process = null;
    this.startPromise = null;
    this.nextRequestId = 1;
    this.pending = new Map();
    this.pendingOutput = "";
    this.stopping = false;
    this.closed = false;
  }

  async start() {
    if (this.closed) {
      throw new CodexAppServerError("app_server_stopped", "ChatGPT assistance stopped.");
    }
    if (this.startPromise) return this.startPromise;
    if (this.process) return;
    const operation = this.#startProcess();
    const tracked = operation.finally(() => {
      if (this.startPromise === tracked) this.startPromise = null;
    });
    this.startPromise = tracked;
    return tracked;
  }

  async request(method, params) {
    if (!ALLOWED_METHODS.has(method)) {
      throw new CodexAppServerError(
        "app_server_method_rejected",
        "Meeting Transcriber rejected an unsupported Codex operation."
      );
    }
    await this.start();
    return this.#sendRequest(method, params);
  }

  stop() {
    const child = this.process;
    this.closed = true;
    this.stopping = true;
    this.process = null;
    this.startPromise = null;
    this.pendingOutput = "";
    this.#rejectPending(new CodexAppServerError(
      "app_server_stopped",
      "ChatGPT assistance stopped."
    ));
    if (child && child.exitCode === null && child.killed !== true) {
      try {
        child.kill();
      } catch {
        // Process shutdown is best effort during application teardown.
      }
    }
  }

  async #startProcess() {
    await Promise.all([
      this.fileSystem.mkdir(this.codexHome, { recursive: true }),
      this.fileSystem.mkdir(this.workspacePath, { recursive: true })
    ]);
    if (this.closed) {
      throw new CodexAppServerError("app_server_stopped", "ChatGPT assistance stopped.");
    }

    let child;
    try {
      child = this.spawnProcess(this.executablePath, [...CODEX_APP_SERVER_ARGS], {
        cwd: this.workspacePath,
        env: createCodexRuntimeEnvironment(this.environment, this.codexHome),
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
        shell: false
      });
    } catch {
      throw new CodexAppServerError(
        "app_server_unavailable",
        "The ChatGPT assistance runtime could not start. Reinstall Meeting Transcriber.",
        { retryable: true }
      );
    }
    if (!child?.stdin || !child?.stdout || typeof child.on !== "function") {
      try {
        child?.kill?.();
      } catch {
        // Invalid injected/native process objects are discarded.
      }
      throw new CodexAppServerError(
        "app_server_unavailable",
        "The ChatGPT assistance runtime could not start.",
        { retryable: true }
      );
    }

    this.process = child;
    this.stopping = false;
    this.pendingOutput = "";
    child.stdout.setEncoding?.("utf8");
    child.stdout.on("data", (chunk) => this.#handleOutput(child, chunk));
    child.stderr?.on?.("data", () => {
      // App-server stderr can include private paths or provider detail. Drain it
      // without retaining or forwarding it.
    });
    child.on("error", () => this.#handleProcessFailure(child));
    child.on("exit", () => this.#handleProcessFailure(child));

    try {
      await this.#sendRequest("initialize", {
        clientInfo: {
          name: "meeting_transcriber",
          title: "Meeting Transcriber",
          version: this.clientVersion
        },
        capabilities: { experimentalApi: false }
      });
      this.#sendNotification("initialized");
    } catch (error) {
      this.#discardProcess(child);
      throw error;
    }
  }

  #sendRequest(method, params) {
    const child = this.process;
    if (!child?.stdin) {
      return Promise.reject(new CodexAppServerError(
        "app_server_unavailable",
        "ChatGPT assistance is unavailable.",
        { retryable: true }
      ));
    }
    const id = this.nextRequestId++;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!this.pending.has(id)) return;
        const error = new CodexAppServerError(
          "app_server_timeout",
          "The ChatGPT assistance runtime did not respond in time.",
          { retryable: true }
        );
        this.#rejectPending(error);
        this.emit("failure", error);
        this.#discardProcess(child);
      }, this.requestTimeoutMs);
      this.pending.set(id, { method, resolve, reject, timeout });
      try {
        const message = params === undefined ? { method, id } : { method, id, params };
        child.stdin.write(`${JSON.stringify(message)}\n`, (error) => {
          if (!error || !this.pending.has(id)) return;
          clearTimeout(timeout);
          this.pending.delete(id);
          reject(new CodexAppServerError(
            "app_server_unavailable",
            "The ChatGPT assistance runtime could not receive the request.",
            { retryable: true }
          ));
        });
      } catch {
        clearTimeout(timeout);
        this.pending.delete(id);
        reject(new CodexAppServerError(
          "app_server_unavailable",
          "The ChatGPT assistance runtime could not receive the request.",
          { retryable: true }
        ));
      }
    });
  }

  #sendNotification(method, params) {
    const child = this.process;
    if (!child?.stdin) throw new CodexAppServerError("app_server_unavailable", "ChatGPT assistance is unavailable.");
    try {
      const message = params === undefined ? { method } : { method, params };
      child.stdin.write(`${JSON.stringify(message)}\n`);
    } catch {
      throw new CodexAppServerError("app_server_unavailable", "ChatGPT assistance is unavailable.");
    }
  }

  #handleOutput(child, rawChunk) {
    if (this.process !== child) return;
    const chunk = typeof rawChunk === "string" ? rawChunk : Buffer.from(rawChunk).toString("utf8");
    this.pendingOutput += chunk;
    let separator = this.pendingOutput.indexOf("\n");
    while (separator >= 0) {
      const line = this.pendingOutput.slice(0, separator).replace(/\r$/u, "");
      this.pendingOutput = this.pendingOutput.slice(separator + 1);
      if (line.length > 0) this.#handleLine(child, line);
      if (this.process !== child) return;
      separator = this.pendingOutput.indexOf("\n");
    }
    if (Buffer.byteLength(this.pendingOutput, "utf8") > MAX_PROTOCOL_LINE_BYTES) {
      this.#failProtocol(child);
    }
  }

  #handleLine(child, line) {
    if (Buffer.byteLength(line, "utf8") > MAX_PROTOCOL_LINE_BYTES) {
      this.#failProtocol(child);
      return;
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.#failProtocol(child);
      return;
    }
    if (!isRecord(message)) {
      this.#failProtocol(child);
      return;
    }

    if (Number.isSafeInteger(message.id) && (Object.hasOwn(message, "result") || Object.hasOwn(message, "error"))) {
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timeout);
      this.pending.delete(message.id);
      if (Object.hasOwn(message, "error")) {
        pending.reject(new CodexAppServerError(
          "app_server_request_failed",
          `ChatGPT assistance could not complete ${publicMethodLabel(pending.method)}.`,
          { retryable: true }
        ));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    if (typeof message.method !== "string") {
      this.#failProtocol(child);
      return;
    }
    if (Object.hasOwn(message, "id")) {
      this.#rejectServerRequest(child, message);
      return;
    }
    this.emit("notification", Object.freeze({ method: message.method, params: message.params }));
  }

  #rejectServerRequest(child, message) {
    try {
      child.stdin.write(`${JSON.stringify({
        id: message.id,
        error: { code: -32_601, message: "Unsupported by Meeting Transcriber" }
      })}\n`);
    } catch {
      // The security event below still terminates the active provider turn.
    }
    this.emit("security-violation", Object.freeze({
      method: message.method,
      threadId: safeIdentifier(message.params?.threadId),
      turnId: safeIdentifier(message.params?.turnId)
    }));
  }

  #failProtocol(child) {
    const error = new CodexAppServerError(
      "app_server_protocol_error",
      "The ChatGPT assistance runtime returned an invalid response."
    );
    this.#rejectPending(error);
    this.emit("failure", error);
    this.#discardProcess(child);
  }

  #handleProcessFailure(child) {
    if (this.process !== child) return;
    const wasStopping = this.stopping;
    this.process = null;
    this.pendingOutput = "";
    const error = new CodexAppServerError(
      wasStopping ? "app_server_stopped" : "app_server_unavailable",
      wasStopping ? "ChatGPT assistance stopped." : "The ChatGPT assistance runtime stopped unexpectedly.",
      { retryable: !wasStopping }
    );
    this.#rejectPending(error);
    if (!wasStopping) this.emit("failure", error);
  }

  #discardProcess(child) {
    if (this.process === child) this.process = null;
    this.pendingOutput = "";
    try {
      if (child.exitCode === null && child.killed !== true) child.kill();
    } catch {
      // Discarding a failed subprocess is best effort.
    }
  }

  #rejectPending(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
  }
}

export function createCodexRuntimeEnvironment(environment, codexHome) {
  const result = {};
  for (const [key, value] of Object.entries(environment ?? {})) {
    if (!CORE_ENVIRONMENT_KEYS.has(key.toUpperCase()) || typeof value !== "string") continue;
    result[key] = value;
  }
  result.CODEX_HOME = codexHome;
  return result;
}

function publicMethodLabel(method) {
  const labels = {
    initialize: "runtime initialization",
    "account/read": "the account check",
    "account/login/start": "ChatGPT sign-in",
    "account/login/cancel": "sign-in cancellation",
    "account/logout": "ChatGPT sign-out",
    "model/list": "the model check",
    "thread/start": "the private assistance session",
    "turn/start": "the assistance request",
    "turn/interrupt": "request cancellation"
  };
  return labels[method] ?? "the request";
}

function safeIdentifier(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 256 ? value : null;
}

function isRecord(value) {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
