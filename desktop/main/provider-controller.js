import { EventEmitter } from "node:events";
import {
  DEFAULT_PROVIDER_MODE,
  PROVIDER_DISCLOSURE,
  PROVIDER_DISCLOSURE_VERSION,
  PROVIDER_LIMITS,
  assertAvailableProviderMode,
  buildTranscriptContext,
  getProviderCatalog,
  normalizeAssistQuestion,
  normalizeProviderContextSnapshot,
  normalizeSessionId
} from "./provider-policy.js";

export class ProviderControllerError extends Error {
  constructor(code, message, { retryable = false } = {}) {
    super(message);
    this.name = "ProviderControllerError";
    this.code = code;
    this.retryable = retryable;
  }
}

export class ProviderController extends EventEmitter {
  constructor({
    chatGPTProvider,
    now = Date.now,
    setTimeoutFn = setTimeout,
    clearTimeoutFn = clearTimeout,
    contextBuilder = buildTranscriptContext
  } = {}) {
    super();
    assertChatGPTProvider(chatGPTProvider);
    if (typeof now !== "function" || typeof setTimeoutFn !== "function"
      || typeof clearTimeoutFn !== "function" || typeof contextBuilder !== "function") {
      throw new TypeError("Provider controller dependencies are invalid.");
    }

    this.chatGPTProvider = chatGPTProvider;
    this.now = now;
    this.setTimeoutFn = setTimeoutFn;
    this.clearTimeoutFn = clearTimeoutFn;
    this.contextBuilder = contextBuilder;
    this.mode = DEFAULT_PROVIDER_MODE;
    this.session = null;
    this.operations = new Set();
    this.requestSequence = 0;
    this.signOutFailed = false;
    this.handleProviderStatusChanged = () => this.emit("status-changed");
    this.chatGPTProvider.on("status-changed", this.handleProviderStatusChanged);
  }

  setMode(value) {
    const mode = assertAvailableProviderMode(value);
    if (mode === this.mode) return this.mode;
    this.cancelRequest();
    this.mode = mode;
    if (this.session) this.session.consentVersion = null;
    this.emit("status-changed");
    return this.mode;
  }

  configure({ mode = this.mode } = {}) {
    this.setMode(assertAvailableProviderMode(mode));
    return Object.freeze({ mode: this.mode });
  }

  startSession(value) {
    const id = normalizeSessionId(value);
    this.cancelRequest();
    this.session = {
      id,
      consentVersion: null,
      requestCount: 0,
      lastRequestAt: null
    };
    return Object.freeze({ sessionId: id, revision: 0 });
  }

  stopSession(sessionId = this.session?.id) {
    if (!this.session || sessionId !== this.session.id) return false;
    this.cancelRequest();
    this.session = null;
    return true;
  }

  grantConsent({ sessionId, disclosureVersion } = {}) {
    if (this.mode === "off") throw providerOffError();
    const id = normalizeSessionId(sessionId);
    if (!this.session || this.session.id !== id) throw invalidSessionError();
    if (disclosureVersion !== PROVIDER_DISCLOSURE_VERSION) {
      throw new ProviderControllerError(
        "consent_version_mismatch",
        "Review the current data-sharing disclosure before continuing."
      );
    }
    this.session.consentVersion = disclosureVersion;
    return Object.freeze({ granted: true, disclosureVersion });
  }

  revokeConsent() {
    this.cancelRequest();
    if (!this.session) return false;
    const hadConsent = this.session.consentVersion !== null;
    this.session.consentVersion = null;
    return hadConsent;
  }

  async connectAccount() {
    if (this.mode !== "chatgpt") throw providerOffError();
    return this.chatGPTProvider.startLogin();
  }

  async cancelLogin() {
    return this.chatGPTProvider.cancelLogin();
  }

  async disconnectAccount() {
    this.cancelRequest();
    if (this.session) this.session.consentVersion = null;
    this.setMode("off");
    this.signOutFailed = true;
    try {
      const disconnected = await this.chatGPTProvider.logout();
      this.signOutFailed = false;
      this.emit("status-changed");
      return disconnected;
    } catch (error) {
      this.emit("status-changed");
      throw error;
    }
  }

  async getStatus() {
    const remote = this.mode === "off"
      ? Object.freeze({
          runtimeState: "ready",
          runtimeVersion: this.chatGPTProvider.runtimeVersion,
          authState: this.signOutFailed ? "sign_out_failed" : "signed_out",
          loginPending: false,
          loginFailed: false,
          planType: null,
          model: null,
          models: Object.freeze([])
        })
      : await this.chatGPTProvider.getStatus();
    const configured = remote.authState === "signed_in" && remote.model !== null;
    return Object.freeze({
      mode: this.mode,
      model: remote.model,
      configured,
      removable: remote.authState === "signed_in"
        || remote.authState === "wrong_method"
        || remote.loginPending === true
        || this.signOutFailed,
      runtimeState: remote.runtimeState,
      runtimeVersion: remote.runtimeVersion,
      authState: remote.authState,
      loginPending: remote.loginPending === true,
      loginFailed: remote.loginFailed === true,
      planType: remote.planType,
      sessionActive: this.session !== null,
      consentGranted: this.session?.consentVersion === PROVIDER_DISCLOSURE_VERSION,
      inFlight: this.operations.size > 0,
      disclosure: PROVIDER_DISCLOSURE,
      catalog: Object.freeze({
        ...getProviderCatalog(),
        chatGPTModels: remote.models
      })
    });
  }

  async requestAssist({ sessionId, contextSnapshot, question, signal, onEvent = () => {} } = {}) {
    // This check intentionally precedes session/question/context/runtime work.
    // Provider Off therefore has a mechanically testable zero-provider boundary.
    if (this.mode === "off") throw providerOffError();
    if (this.mode !== "chatgpt") {
      throw new ProviderControllerError(
        "provider_unavailable",
        "The selected assistance provider is unavailable."
      );
    }
    if (!this.session || normalizeSessionId(sessionId) !== this.session.id) {
      throw invalidSessionError();
    }
    if (this.session.consentVersion !== PROVIDER_DISCLOSURE_VERSION) {
      throw new ProviderControllerError(
        "consent_required",
        "Approve data sharing for this meeting before requesting assistance."
      );
    }
    const snapshot = normalizeProviderContextSnapshot(contextSnapshot, {
      expectedSessionId: this.session.id
    });
    if (snapshot.segments.length === 0) {
      throw new ProviderControllerError(
        "assist_context_empty",
        "Wait for finalized transcript text before requesting assistance."
      );
    }
    if (this.session.requestCount >= PROVIDER_LIMITS.maxRequestsPerSession) {
      throw new ProviderControllerError(
        "session_request_limit",
        "This meeting has reached its assistance request limit."
      );
    }
    const currentTime = this.now();
    if (this.session.lastRequestAt !== null
      && currentTime - this.session.lastRequestAt < PROVIDER_LIMITS.minRequestIntervalMs) {
      throw new ProviderControllerError(
        "provider_rate_limit",
        "Wait a moment before requesting assistance again."
      );
    }
    const normalizedQuestion = normalizeAssistQuestion(question);
    if (typeof onEvent !== "function") throw new TypeError("onEvent must be a function.");

    const operation = {
      requestId: `assist-${++this.requestSequence}`,
      session: this.session,
      snapshot,
      revision: snapshot.revision,
      abortController: new AbortController(),
      abortReason: null,
      timeout: null,
      removeExternalAbort: null
    };
    this.operations.add(operation);
    operation.session.requestCount += 1;
    operation.session.lastRequestAt = currentTime;
    operation.timeout = this.setTimeoutFn(() => {
      operation.abortReason = "timeout";
      operation.abortController.abort();
    }, PROVIDER_LIMITS.requestTimeoutMs);
    if (signal) {
      const abortFromCaller = () => {
        operation.abortReason = "canceled";
        operation.abortController.abort();
      };
      if (signal.aborted) abortFromCaller();
      else {
        signal.addEventListener("abort", abortFromCaller, { once: true });
        operation.removeExternalAbort = () => signal.removeEventListener("abort", abortFromCaller);
      }
    }

    try {
      throwIfOperationAborted(operation);
      const context = this.contextBuilder(operation.snapshot);
      if (typeof context !== "string"
        || Buffer.byteLength(context, "utf8") > PROVIDER_LIMITS.maxContextBytes) {
        throw new ProviderControllerError(
          "provider_context_too_large",
          "The meeting context is too large for an assistance request."
        );
      }
      throwIfOperationAborted(operation);
      if (this.session !== operation.session) throw abortedRequestError();

      const result = await this.chatGPTProvider.streamAssist({
        model: null,
        question: normalizedQuestion,
        context,
        signal: operation.abortController.signal,
        onEvent: async (event) => {
          if (operation.abortController.signal.aborted || this.session !== operation.session) return;
          const normalized = normalizeProviderEvent(event);
          const envelope = Object.freeze({
            ...normalized,
            requestId: operation.requestId,
            sessionId: operation.session.id,
            revision: operation.revision
          });
          this.emit("event", envelope);
          await onEvent(envelope);
        }
      });
      throwIfOperationAborted(operation);
      if (this.session !== operation.session) throw abortedRequestError();
      return Object.freeze({
        requestId: operation.requestId,
        sessionId: operation.session.id,
        revision: operation.revision,
        text: typeof result?.text === "string" ? result.text : "",
        usage: normalizeUsage(result?.usage)
      });
    } catch (error) {
      if (operation.abortReason === "timeout") {
        throw new ProviderControllerError(
          "provider_timeout",
          "The assistance request timed out.",
          { retryable: true }
        );
      }
      if (operation.abortReason === "canceled" || operation.abortController.signal.aborted) {
        throw abortedRequestError();
      }
      throw sanitizeProviderFailure(error);
    } finally {
      this.clearTimeoutFn(operation.timeout);
      operation.removeExternalAbort?.();
      this.operations.delete(operation);
    }
  }

  cancelRequest() {
    let canceled = false;
    for (const operation of this.operations) {
      if (operation.abortController.signal.aborted) continue;
      operation.abortReason = "canceled";
      operation.abortController.abort();
      canceled = true;
    }
    return canceled;
  }

  destroy() {
    this.cancelRequest();
    this.chatGPTProvider.off?.("status-changed", this.handleProviderStatusChanged);
    this.chatGPTProvider.destroy();
    this.removeAllListeners();
  }
}

function normalizeProviderEvent(value) {
  if (value?.type === "delta" && typeof value.delta === "string") {
    return Object.freeze({ type: "delta", delta: value.delta });
  }
  if (value?.type === "completed" && typeof value.text === "string") {
    return Object.freeze({ type: "completed", text: value.text, usage: normalizeUsage(value.usage) });
  }
  throw new ProviderControllerError(
    "provider_protocol_error",
    "The assistance provider returned an invalid event."
  );
}

function normalizeUsage(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.freeze({
    inputTokens: normalizeTokenCount(value.inputTokens),
    outputTokens: normalizeTokenCount(value.outputTokens),
    totalTokens: normalizeTokenCount(value.totalTokens)
  });
}

function normalizeTokenCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function sanitizeProviderFailure(error) {
  if (error instanceof ProviderControllerError) return error;
  const knownCode = typeof error?.code === "string" && /^[a-z][a-z0-9_]{1,63}$/u.test(error.code)
    ? error.code
    : null;
  const knownMessages = new Map([
    ["chatgpt_sign_in_required", "Connect ChatGPT in Settings before requesting assistance."],
    ["chatgpt_model_unavailable", "No compatible ChatGPT model is currently available for meeting assistance."],
    ["app_server_unavailable", "The ChatGPT assistance runtime is unavailable."],
    ["app_server_timeout", "The ChatGPT assistance runtime did not respond in time."],
    ["app_server_protocol_error", "The ChatGPT assistance runtime returned an invalid response."],
    ["app_server_request_failed", "The ChatGPT assistance runtime could not complete the request."],
    ["provider_unavailable", "ChatGPT assistance is temporarily unavailable."],
    ["provider_request_aborted", "The assistance request was canceled."],
    ["provider_tool_use_rejected", "ChatGPT attempted an operation that Meeting Transcriber does not allow."],
    ["provider_response_too_large", "ChatGPT returned more data than this request allows."],
    ["provider_output_too_large", "ChatGPT returned more text than this request allows."],
    ["provider_protocol_error", "ChatGPT returned an invalid assistance response."],
    ["provider_incomplete_response", "ChatGPT ended the response before it was complete."],
    ["provider_request_failed", "ChatGPT could not complete the assistance request."],
    ["provider_event_handler_failed", "The assistance response could not be delivered."]
  ]);
  if (knownCode && knownMessages.has(knownCode)) {
    return new ProviderControllerError(knownCode, knownMessages.get(knownCode), {
      retryable: error?.retryable === true
    });
  }
  return new ProviderControllerError(
    "provider_failure",
    "The assistance request failed without affecting transcription."
  );
}

function throwIfOperationAborted(operation) {
  if (operation.abortController.signal.aborted) throw abortedRequestError();
}

function providerOffError() {
  return new ProviderControllerError("provider_off", "Meeting assistance is turned off.");
}

function invalidSessionError() {
  return new ProviderControllerError(
    "invalid_session",
    "The assistance request does not belong to the active meeting."
  );
}

function abortedRequestError() {
  return new ProviderControllerError("provider_request_aborted", "The assistance request was canceled.");
}

function assertChatGPTProvider(value) {
  if (typeof value?.runtimeVersion !== "string" || value.runtimeVersion.length === 0) {
    throw new TypeError("A ChatGPT provider is required.");
  }
  for (const method of [
    "on",
    "getStatus",
    "startLogin",
    "cancelLogin",
    "logout",
    "streamAssist",
    "destroy"
  ]) {
    if (typeof value?.[method] !== "function") throw new TypeError("A ChatGPT provider is required.");
  }
}
