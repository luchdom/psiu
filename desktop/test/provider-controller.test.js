import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { ProviderController } from "../main/provider-controller.js";
import {
  PROVIDER_DISCLOSURE_VERSION,
  PROVIDER_LIMITS
} from "../main/provider-policy.js";

test("Provider Off short-circuits before context or ChatGPT runtime work", async () => {
  let contextCalls = 0;
  const chatGPT = createChatGPTProvider();
  const controller = new ProviderController({
    chatGPTProvider: chatGPT,
    contextBuilder: () => {
      contextCalls += 1;
      return "[]";
    }
  });

  await assert.rejects(controller.requestAssist({}), { code: "provider_off" });
  assert.equal(contextCalls, 0);
  assert.equal(chatGPT.streamCalls, 0);
  assert.equal(chatGPT.statusCalls, 0);
});

test("approval is exact, bound to one context and consumed by one request", async () => {
  const chatGPT = createChatGPTProvider();
  const controller = readyController({ chatGPT, sessionId: "meeting-one" });
  const context = createContextSnapshot("meeting-one");
  const ask = (approval, contextSnapshot = context) => controller.requestAssist({
    sessionId: "meeting-one", contextSnapshot, question: "What should I say?", approval
  });
  await assert.rejects(ask(undefined), { code: "consent_required" });
  await assert.rejects(ask({ ...approve(context), disclosureVersion: "old" }), { code: "consent_required" });
  await assert.rejects(ask(approve(context), createContextSnapshot("meeting-one")), { code: "consent_required" });
  const approval = approve(context);
  await ask(approval);
  await assert.rejects(ask(approval), { code: "consent_required" });
  controller.startSession("meeting-two");
  await assert.rejects(ask(approve(context)), { code: "invalid_session" });
  assert.equal(await controller.disconnectAccount(), true);
  assert.equal(chatGPT.logoutCalls, 1);
  await assert.rejects(ask(approve(context)), { code: "provider_off" });
  assert.equal(chatGPT.streamCalls, 1);
});

test("an explicit model comes from the signed-in catalogue and does not silently fall back", async () => {
  const model = { id: "test-image", label: "Test image", supportsImages: true };
  const status = createStatus({ models: [createStatus().model, model] });
  const chatGPT = createChatGPTProvider({ status });
  const controller = readyController({ chatGPT, sessionId: "meeting-model" });
  controller.configure({ model: model.id });
  assert.equal((await controller.getStatus()).model, model);
  const context = createContextSnapshot("meeting-model");
  await assert.rejects(request(controller, "meeting-model"), { code: "consent_required" });
  await controller.requestAssist({
    sessionId: "meeting-model", contextSnapshot: context, question: "What next?",
    approval: { ...approve(context), model: model.id }
  });
  controller.configure({ model: "removed" });
  const unavailable = await controller.getStatus();
  assert.equal(unavailable.configured, false);
  assert.equal(unavailable.model, null);
  controller.configure({ model: null });
  assert.equal((await controller.getStatus()).model, status.model);
});

test("controller forwards normalized request identity without exposing account secrets", async () => {
  const delivered = [];
  const chatGPT = createChatGPTProvider({
    privateToken: "PRIVATE_CHATGPT_TOKEN_CANARY",
    async streamAssist({ model, onEvent }) {
      this.streamCalls += 1;
      assert.equal(model, "gpt-5.6-luna");
      await onEvent({ type: "delta", delta: "Use " });
      await onEvent({
        type: "completed",
        text: "Use the Friday example.",
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
      });
      return {
        text: "Use the Friday example.",
        usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }
      };
    }
  });
  const controller = readyController({ chatGPT, sessionId: "meeting-events" });

  const context = createContextSnapshot("meeting-events", 1);
  const result = await controller.requestAssist({
    sessionId: "meeting-events",
    contextSnapshot: context,
    approval: approve(context),
    question: "What should I say?",
    onEvent: (event) => delivered.push(event)
  });
  assert.equal(result.text, "Use the Friday example.");
  assert.equal(result.revision, 1);
  assert.equal(JSON.stringify(result).includes(chatGPT.privateToken), false);
  assert.deepEqual(delivered.map(({ type, sessionId, revision }) => ({ type, sessionId, revision })), [
    { type: "delta", sessionId: "meeting-events", revision: 1 },
    { type: "completed", sessionId: "meeting-events", revision: 1 }
  ]);
  const status = await controller.getStatus();
  assert.equal(JSON.stringify(status).includes(chatGPT.privateToken), false);
  assert.equal(status.authState, "signed_in");
  assert.equal(status.configured, true);
  assert.equal(status.removable, true);
  assert.equal(status.inFlight, false);
});

test("controller projects wrong-method state as removable without account identity", async () => {
  const chatGPT = createChatGPTProvider({
    status: createStatus({ authState: "wrong_method", model: null, models: [] })
  });
  const controller = new ProviderController({ chatGPTProvider: chatGPT });
  controller.setMode("chatgpt");

  const status = await controller.getStatus();
  assert.equal(status.authState, "wrong_method");
  assert.equal(status.configured, false);
  assert.equal(status.removable, true);
  assert.equal(JSON.stringify(status).includes("email"), false);
  assert.equal(JSON.stringify(status).includes("accountId"), false);
});

test("browser sign-in controls stay main-owned and status notifications are forwarded", async () => {
  const chatGPT = createChatGPTProvider();
  const controller = new ProviderController({ chatGPTProvider: chatGPT });
  controller.setMode("chatgpt");
  let notifications = 0;
  controller.on("status-changed", () => { notifications += 1; });

  assert.deepEqual(await controller.connectAccount(), {
    loginId: "login-1",
    authUrl: "https://auth.openai.com/authorize?opaque=1"
  });
  chatGPT.emit("status-changed");
  assert.equal(notifications, 1);
  assert.equal(await controller.cancelLogin(), true);
  assert.equal(chatGPT.cancelLoginCalls, 1);
});

test("sign-out failure still turns assistance Off and remains retryable", async () => {
  const chatGPT = createChatGPTProvider();
  chatGPT.logout = async () => {
    chatGPT.logoutCalls += 1;
    throw Object.assign(new Error("private keyring detail"), { code: "chatgpt_logout_failed" });
  };
  const controller = new ProviderController({ chatGPTProvider: chatGPT });
  controller.setMode("chatgpt");
  controller.startSession("meeting-signout");

  await assert.rejects(controller.disconnectAccount(), { code: "chatgpt_logout_failed" });
  const status = await controller.getStatus();
  assert.equal(status.mode, "off");
  assert.equal(status.authState, "sign_out_failed");
  assert.equal(status.removable, true);
  assert.equal(chatGPT.statusCalls, 0, "Off status must not restart the provider runtime");
});

test("controller transport supports outer cancellation without retry", async () => {
  let providerCalls = 0;
  let startedResolve;
  const started = new Promise((resolve) => { startedResolve = resolve; });
  const chatGPT = createChatGPTProvider({
    streamAssist({ signal }) {
      this.streamCalls += 1;
      providerCalls += 1;
      startedResolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => {
          reject(Object.assign(new Error("private abort detail"), {
            code: "provider_request_aborted"
          }));
        }, { once: true });
      });
    }
  });
  const controller = readyController({ chatGPT, sessionId: "meeting-busy" });

  const first = request(controller, "meeting-busy");
  await started;
  assert.equal(controller.cancelRequest(), true);
  await assert.rejects(first, { code: "provider_request_aborted" });
  assert.equal(providerCalls, 1);
  assert.equal(controller.cancelRequest(), false);
});

test("controller enforces timeout, rate, and six-request session caps with no retries", async () => {
  let currentTime = 1_000;
  let timeoutCallback;
  const timingController = readyController({
    chatGPT: createChatGPTProvider({
      streamAssist({ signal }) {
        this.streamCalls += 1;
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("ignored")), { once: true });
        });
      }
    }),
    sessionId: "meeting-timeout",
    now: () => currentTime,
    setTimeoutFn: (callback, milliseconds) => {
      assert.equal(milliseconds, PROVIDER_LIMITS.requestTimeoutMs);
      timeoutCallback = callback;
      return 1;
    },
    clearTimeoutFn: () => {}
  });
  const timed = request(timingController, "meeting-timeout");
  await new Promise((resolve) => setImmediate(resolve));
  timeoutCallback();
  await assert.rejects(timed, { code: "provider_timeout" });

  const chatGPT = createChatGPTProvider();
  const capped = readyController({ chatGPT, sessionId: "meeting-capped", now: () => currentTime });
  await request(capped, "meeting-capped");
  await assert.rejects(request(capped, "meeting-capped"), { code: "provider_rate_limit" });
  for (let index = 1; index < PROVIDER_LIMITS.maxRequestsPerSession; index += 1) {
    currentTime += PROVIDER_LIMITS.minRequestIntervalMs;
    await request(capped, "meeting-capped");
  }
  currentTime += PROVIDER_LIMITS.minRequestIntervalMs;
  await assert.rejects(request(capped, "meeting-capped"), { code: "session_request_limit" });
  assert.equal(chatGPT.streamCalls, PROVIDER_LIMITS.maxRequestsPerSession);
});

test("provider failure is sanitized and leaves meeting context usable", async () => {
  const chatGPT = createChatGPTProvider({
    async streamAssist() {
      this.streamCalls += 1;
      throw new Error("PRIVATE_CHATGPT_TOKEN_CANARY transcript payload");
    }
  });
  const controller = readyController({ chatGPT, sessionId: "meeting-failure" });
  const error = await request(controller, "meeting-failure").catch((failure) => failure);
  assert.equal(error.code, "provider_failure");
  assert.equal(error.message.includes("CANARY"), false);
  assert.equal(chatGPT.streamCalls, 1);
  const status = await controller.getStatus();
  assert.equal(status.sessionActive, true);
  assert.equal(status.inFlight, false);
});

function readyController({ chatGPT, sessionId, ...dependencies }) {
  const controller = new ProviderController({ chatGPTProvider: chatGPT, ...dependencies });
  controller.setMode("chatgpt");
  controller.startSession(sessionId);
  return controller;
}

function request(controller, sessionId) {
  const context = createContextSnapshot(sessionId);
  return controller.requestAssist({
    sessionId,
    contextSnapshot: context,
    approval: approve(context),
    question: "What should I say?"
  });
}

function createContextSnapshot(sessionId, revision = 1) {
  const segment = Object.freeze({
    id: "segment-1",
    revision: 1,
    start_ms: 1_000,
    end_ms: 2_000,
    track: "system",
    text: "Friday is better.",
    language: "en",
    speaker_id: "speaker-1"
  });
  return Object.freeze({
    sessionId,
    revision,
    transcriptChars: segment.text.length,
    segments: Object.freeze([segment])
  });
}

function approve(context) {
  return { context, disclosureVersion: PROVIDER_DISCLOSURE_VERSION, model: "gpt-5.6-luna", assertCurrent() {} };
}

function createChatGPTProvider({ status = createStatus(), privateToken = null, streamAssist } = {}) {
  const provider = new EventEmitter();
  provider.runtimeVersion = "0.144.5";
  provider.privateToken = privateToken;
  provider.statusCalls = 0;
  provider.streamCalls = 0;
  provider.logoutCalls = 0;
  provider.cancelLoginCalls = 0;
  provider.getStatus = async () => {
    provider.statusCalls += 1;
    return status;
  };
  provider.startLogin = async () => ({
    loginId: "login-1",
    authUrl: "https://auth.openai.com/authorize?opaque=1"
  });
  provider.cancelLogin = async () => {
    provider.cancelLoginCalls += 1;
    return true;
  };
  provider.logout = async () => {
    provider.logoutCalls += 1;
    return true;
  };
  provider.streamAssist = streamAssist
    ? streamAssist.bind(provider)
    : async () => {
        provider.streamCalls += 1;
        return { text: "Answer", usage: null };
      };
  provider.destroy = () => {};
  return provider;
}

function createStatus(overrides = {}) {
  const model = Object.freeze({ id: "gpt-5.6-luna", label: "GPT-5.6 Luna", isDefault: true });
  return Object.freeze({
    runtimeState: "ready",
    runtimeVersion: "0.144.5",
    authState: "signed_in",
    loginPending: false,
    loginFailed: false,
    planType: "plus",
    model,
    models: Object.freeze([model]),
    ...overrides
  });
}
