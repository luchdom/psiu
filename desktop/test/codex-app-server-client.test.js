import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough, Writable } from "node:stream";
import test from "node:test";
import {
  CODEX_APP_SERVER_ARGS,
  CODEX_DISABLED_FEATURES,
  CodexAppServerClient,
  createCodexRuntimeEnvironment
} from "../main/codex-app-server-client.js";

test("Codex runtime environment keeps only core process values and an app-local CODEX_HOME", () => {
  const codexHome = path.resolve("private-codex-home");
  const environment = createCodexRuntimeEnvironment({
    PATH: "C:\\Windows",
    TEMP: "C:\\Temp",
    OPENAI_API_KEY: "PRIVATE_OPENAI_KEY_CANARY",
    CODEX_API_KEY: "PRIVATE_CODEX_KEY_CANARY",
    AWS_SECRET_ACCESS_KEY: "PRIVATE_AWS_KEY_CANARY",
    MEETING_TRANSCRIBER_PRIVATE: "PRIVATE_APP_CANARY"
  }, codexHome);

  assert.deepEqual(environment, {
    PATH: "C:\\Windows",
    TEMP: "C:\\Temp",
    CODEX_HOME: codexHome
  });
  assert.doesNotMatch(JSON.stringify(environment), /PRIVATE_.*CANARY/);
});

test("client starts only the pinned no-tool app-server command and speaks bounded JSON-RPC", async () => {
  let spawnCalls = 0;
  let spawnArguments;
  const child = createChild((message, process) => {
    if (message.method === "initialize") {
      process.respond(message.id, { userAgent: "codex" });
    } else if (message.method === "account/read") {
      process.respond(message.id, { account: null });
    } else if (message.method === "account/logout") {
      process.respond(message.id, {});
    }
  });
  const client = createClient({
    spawnProcess(executable, args, options) {
      spawnCalls += 1;
      spawnArguments = { executable, args, options };
      return child;
    }
  });

  assert.deepEqual(await client.request("account/read", { refreshToken: false }), { account: null });
  assert.deepEqual(await client.request("account/logout"), {});
  assert.equal(spawnCalls, 1);
  assert.deepEqual(spawnArguments.args, CODEX_APP_SERVER_ARGS);
  assert.equal(spawnArguments.options.shell, false);
  assert.equal(spawnArguments.options.windowsHide, true);
  assert.equal(spawnArguments.options.env.CODEX_HOME, path.resolve("codex-home"));
  assert.equal(Object.hasOwn(spawnArguments.options.env, "OPENAI_API_KEY"), false);
  for (const feature of CODEX_DISABLED_FEATURES) {
    const index = spawnArguments.args.findIndex((value, candidateIndex) => (
      value === "--disable" && spawnArguments.args[candidateIndex + 1] === feature
    ));
    assert.notEqual(index, -1, `${feature} must be disabled`);
  }
  assert.equal(spawnArguments.args.includes('model_provider="openai"'), true);
  assert.equal(spawnArguments.args.includes("mcp_servers={}"), true);
  assert.equal(spawnArguments.args.includes("tools.web_search=false"), true);

  const initialize = child.messages.find(({ method }) => method === "initialize");
  assert.equal(initialize.params.clientInfo.name, "meeting_transcriber");
  assert.deepEqual(child.messages.find(({ method }) => method === "initialized"), {
    method: "initialized"
  });
  assert.equal(Object.hasOwn(child.messages.find(({ method }) => method === "account/logout"), "params"), false);
});

test("unsupported methods are rejected before the subprocess can start", async () => {
  let spawnCalls = 0;
  const client = createClient({
    spawnProcess() {
      spawnCalls += 1;
      return createChild(() => {});
    }
  });

  await assert.rejects(client.request("fs/readFile", { path: "private" }), {
    code: "app_server_method_rejected"
  });
  assert.equal(spawnCalls, 0);
});

test("a revoked request is rejected after runtime startup and before the client writes it", async () => {
  let replyToInitialize;
  let notifyInitializing;
  const initializing = new Promise((resolve) => { notifyInitializing = resolve; });
  const child = createChild((message, process) => {
    if (message.method === "initialize") {
      replyToInitialize = () => process.respond(message.id, {});
      notifyInitializing();
    }
  });
  const client = createClient({ spawnProcess: () => child });
  let revoked = false;
  const pending = client.request("turn/start", { threadId: "thread-1" }, {
    beforeSend() {
      assert.equal(revoked, true);
      throw Object.assign(new Error("Request canceled"), { code: "provider_request_aborted" });
    }
  });
  await initializing;
  revoked = true;
  replyToInitialize();
  await assert.rejects(pending, { code: "provider_request_aborted" });
  assert.equal(child.messages.some(({ method }) => method === "turn/start"), false);
});

test("server requests are denied and surfaced as security violations without executing anything", async () => {
  const child = createChild((message, process) => {
    if (message.method === "initialize") process.respond(message.id, {});
    if (message.method === "account/read") process.respond(message.id, { account: null });
  });
  const client = createClient({ spawnProcess: () => child });
  await client.request("account/read", { refreshToken: false });
  const violations = [];
  client.on("security-violation", (event) => violations.push(event));

  child.stdout.write(`${JSON.stringify({
    id: "server-request-1",
    method: "item/commandExecution/requestApproval",
    params: { threadId: "thread-1", turnId: "turn-1", command: "PRIVATE_COMMAND_CANARY" }
  })}\n`);
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(violations, [{
    method: "item/commandExecution/requestApproval",
    threadId: "thread-1",
    turnId: "turn-1"
  }]);
  const rejection = child.messages.find(({ id }) => id === "server-request-1");
  assert.equal(rejection.error.code, -32_601);
  assert.doesNotMatch(JSON.stringify(rejection), /PRIVATE_COMMAND_CANARY/);
});

test("malformed protocol terminates the runtime and rejects pending work with a sanitized error", async () => {
  const child = createChild((message, process) => {
    if (message.method === "initialize") process.respond(message.id, {});
  });
  const client = createClient({ spawnProcess: () => child });
  const pending = client.request("account/read", { refreshToken: false });
  await new Promise((resolve) => setImmediate(resolve));
  child.stdout.write("PRIVATE_PROTOCOL_CANARY not-json\n");

  const error = await pending.catch((failure) => failure);
  assert.equal(error.code, "app_server_protocol_error");
  assert.doesNotMatch(error.message, /PRIVATE_PROTOCOL_CANARY|not-json/);
  assert.equal(child.killed, true);
});

test("an oversized unterminated protocol line fails closed before JSON parsing", async () => {
  const child = createChild((message, process) => {
    if (message.method === "initialize") process.respond(message.id, {});
  });
  const client = createClient({ spawnProcess: () => child });
  const pending = client.request("account/read", { refreshToken: false });
  await new Promise((resolve) => setImmediate(resolve));
  child.stdout.write("x".repeat(1_048_577));

  const error = await pending.catch((failure) => failure);
  assert.equal(error.code, "app_server_protocol_error");
  assert.equal(child.killed, true);
});

test("a request timeout terminates the runtime so untracked work cannot continue", async () => {
  const child = createChild((message, process) => {
    if (message.method === "initialize") process.respond(message.id, {});
  });
  const client = createClient({
    spawnProcess: () => child,
    requestTimeoutMs: 20
  });

  const error = await client.request("account/read", { refreshToken: false }).catch((failure) => failure);
  assert.equal(error.code, "app_server_timeout");
  assert.equal(child.killed, true);
});

test("stop prevents an in-progress startup from spawning later", async () => {
  let releaseDirectories;
  let spawnCalls = 0;
  const directoriesReady = new Promise((resolve) => { releaseDirectories = resolve; });
  const client = createClient({
    spawnProcess() {
      spawnCalls += 1;
      return createChild(() => {});
    },
    fileSystem: { mkdir: async () => directoriesReady }
  });

  const pending = client.request("account/read", { refreshToken: false });
  await new Promise((resolve) => setImmediate(resolve));
  client.stop();
  releaseDirectories();

  await assert.rejects(pending, { code: "app_server_stopped" });
  await assert.rejects(client.request("account/read", { refreshToken: false }), {
    code: "app_server_stopped"
  });
  assert.equal(spawnCalls, 0);
});

function createClient({ spawnProcess, ...overrides }) {
  return new CodexAppServerClient({
    executablePath: path.resolve("codex.exe"),
    codexHome: path.resolve("codex-home"),
    workspacePath: path.resolve("codex-workspace"),
    clientVersion: "0.11.0",
    runtimeVersion: "0.144.5",
    spawnProcess,
    fileSystem: { mkdir: async () => {} },
    environment: {
      PATH: "C:\\Windows",
      OPENAI_API_KEY: "PRIVATE_OPENAI_KEY_CANARY"
    },
    ...overrides
  });
}

function createChild(responder) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.exitCode = null;
  child.killed = false;
  child.messages = [];
  let pendingInput = "";
  child.stdin = new Writable({
    write(chunk, _encoding, callback) {
      pendingInput += chunk.toString("utf8");
      let separator = pendingInput.indexOf("\n");
      while (separator >= 0) {
        const line = pendingInput.slice(0, separator);
        pendingInput = pendingInput.slice(separator + 1);
        if (line) {
          const message = JSON.parse(line);
          child.messages.push(message);
          queueMicrotask(() => responder(message, child));
        }
        separator = pendingInput.indexOf("\n");
      }
      callback();
    }
  });
  child.respond = (id, result) => {
    child.stdout.write(`${JSON.stringify({ id, result })}\n`);
  };
  child.kill = () => {
    child.killed = true;
    child.exitCode = 0;
    child.emit("exit", 0, null);
    return true;
  };
  return child;
}
