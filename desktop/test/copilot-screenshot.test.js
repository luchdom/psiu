import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { AssistController } from "../main/assist-controller.js";
import { createAssistProviderAdapter } from "../main/assist-provider-adapter.js";
import { ChatGPTProvider } from "../main/chatgpt-provider.js";
import { captureOverlayScreenshot, normalizeCopilotScreenshot } from "../main/copilot-screenshot.js";
import { ProviderController } from "../main/provider-controller.js";
import { PROVIDER_DISCLOSURE_VERSION, PROVIDER_LIMITS } from "../main/provider-policy.js";

const PREFIX = "data:image/jpeg;base64,";
// A synthetic single-pixel JPEG, with optional APP metadata removed.
const JPEG = Buffer.from([
  "/9j/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6",
  "Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAA",
  "ECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImK",
  "kpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgIDBQMDAwUGBQUFBQYIBgYGBgYICggICAgICAoKCgoKCgoKDAwMDAwMDg4ODg4PDw8PDw8P/9s",
  "AQwECAgIEBAQHBAQHEAsJCxAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQ/90ABAAB/9oADAMBAAIRAxEAPwDj6KKK/ZD8fP/Z"
].join(""), "base64");
const SCREENSHOT = PREFIX + JPEG.toString("base64");

test("capture selects the exact overlay display and bounds the JPEG", async () => {
  const encodedQualities = [];
  const thumbnail = {
    isEmpty: () => false,
    getSize: () => ({ width: 1920, height: 1080 }),
    resize(size) {
      assert.deepEqual(size, { width: 1280, height: 720 });
      return {
        toJPEG(quality) {
          encodedQualities.push(quality);
          return quality === 80 ? Buffer.alloc(384 * 1024 + 1) : JPEG;
        }
      };
    }
  };
  const result = await captureOverlayScreenshot(captureDependencies({
    getSources(options) {
      assert.deepEqual(options, { types: ["screen"], thumbnailSize: { width: 1280, height: 800 } });
      return [{ display_id: "20", get thumbnail() { assert.fail("wrong display was read"); } },
        { display_id: "42", thumbnail }];
    }
  }));
  assert.deepEqual(result, { dataUrl: SCREENSHOT, displayId: 42 });
  assert.deepEqual(encodedQualities, [80, 60]);
});

test("denied screen access, missing display identity, duplicate sources, and invalid images fail closed", async () => {
  await assert.rejects(captureOverlayScreenshot(captureDependencies({
    getSources: () => assert.fail("capture attempted without screen access"),
    permission: "denied"
  })), { code: "screenshot_permission_denied" });
  for (const sources of [
    [{ display_id: "20" }, { display_id: "" }],
    [{ display_id: "42" }, { display_id: "42" }],
    [{ display_id: "42", thumbnail: {
      isEmpty: () => false,
      getSize: () => ({ width: 1, height: 1 }),
      toJPEG: () => Buffer.from("not a JPEG")
    } }]
  ]) {
    await assert.rejects(captureOverlayScreenshot(captureDependencies({ getSources: () => sources })), {
      code: "screenshot_unavailable"
    });
  }
});

test("capture discards the frame when the overlay moves to another display", async () => {
  let matchingDisplay = 42;
  const dependencies = captureDependencies({
    getSources() {
      matchingDisplay = 13;
      return [{ display_id: "42", get thumbnail() { assert.fail("the stale display was read"); } }];
    }
  });
  dependencies.screen.getDisplayMatching = () => ({ id: matchingDisplay });
  await assert.rejects(captureOverlayScreenshot(dependencies), { code: "screenshot_unavailable" });
});

test("macOS must report an existing screen grant before any source enumeration", async () => {
  for (const status of ["unknown", "not-determined"]) {
    let enumerated = false;
    const dependencies = captureDependencies({
      permission: status,
      getSources() {
        enumerated = true;
        return [{
          display_id: "42",
          get thumbnail() { assert.fail("Unapproved thumbnail was read."); }
        }];
      }
    });
    await assert.rejects(captureOverlayScreenshot(dependencies), { code: "screenshot_permission_denied" });
    assert.equal(enumerated, false);
  }

  let status = "granted";
  const dependencies = captureDependencies({
    getSources() {
      status = "denied";
      return [{ display_id: "42", get thumbnail() { assert.fail("Access was revoked."); } }];
    }
  });
  dependencies.systemPreferences.getMediaAccessStatus = () => status;
  await assert.rejects(captureOverlayScreenshot(dependencies), { code: "screenshot_permission_denied" });
});

test("only canonical inline JPEGs with bounded encoded pixels and bytes are accepted", () => {
  assert.equal(normalizeCopilotScreenshot(undefined), undefined);
  assert.equal(normalizeCopilotScreenshot(SCREENSHOT), SCREENSHOT);
  const tooWide = Buffer.from(JPEG);
  tooWide.writeUInt16BE(1281, 9);
  for (const value of [
    null,
    "https://example.com/image.jpg",
    "data:image/png;base64," + JPEG.toString("base64"),
    PREFIX + JPEG.toString("base64") + "\n",
    PREFIX + tooWide.toString("base64"),
    PREFIX + "A".repeat(512 * 1024 + 4)
  ]) {
    assert.throws(() => normalizeCopilotScreenshot(value), { code: "screenshot_invalid" });
  }
});

test("one image crosses the assistance pipeline per explicit turn and echoes do not exceed the queue budget", async () => {
  const approvers = [];
  const { assist, requests, advanceClock } = createPipeline({
    contextBuilder: () => "x".repeat(PROVIDER_LIMITS.maxContextBytes)
  });
  const screenshot = largeScreenshot();
  const events = [];
  assist.on("event", (event) => events.push(event));
  const options = { screenshot, assertCurrent: (destination) => {
    if (requests.at(-1).method === "thread/start") approvers.push(destination);
  } };
  assert.equal((await ask(assist, options)).status, "completed");

  const imageTurn = requests.find(({ method }) => method === "turn/start");
  assert.deepEqual(imageTurn.params.input[1], { type: "image", url: screenshot });
  assert.equal(imageTurn.params.input.length, 2);
  assert.deepEqual(approvers, [{ model: "gpt-5.6-luna" }]);
  assert.equal(JSON.stringify(events).includes("data:image"), false);
  advanceClock();
  assert.equal((await ask(assist)).status, "completed");
  const textOnlyTurn = requests.filter(({ method }) => method === "turn/start").at(-1);
  assert.deepEqual(textOnlyTurn.params.input.map(({ type }) => type), ["text"]);
});

test("denied consent, late revocation, canceled auth, and a changed account send no image", async () => {
  const denied = createPipeline();
  assert.equal((await ask(denied.assist, { screenshot: SCREENSHOT, approved: false })).status, "error");
  assert.deepEqual(denied.requests, []);

  const revoked = createPipeline();
  const revokedResult = await ask(revoked.assist, {
    screenshot: SCREENSHOT,
    assertCurrent() { throw new Error("private revoked input"); }
  });
  assert.equal(revokedResult.event.error.code, "provider_request_aborted");
  assert.equal(revoked.requests.some(({ method }) => method === "turn/start"), false);
  assert.equal(JSON.stringify(revokedResult).includes("private revoked input"), false);

  const switched = createPipeline({
    beforeThreadReady({ client }) { client.emit("notification", { method: "account/updated" }); }
  });
  const switchedResult = await ask(switched.assist, { screenshot: SCREENSHOT });
  assert.equal(switchedResult.event.error.code, "provider_request_aborted");
  assert.equal(switched.requests.some(({ method }) => method === "turn/start"), false);

  const canceled = createPipeline({
    beforeThreadReady() { canceled.assist.cancel(); }
  });
  assert.equal((await ask(canceled.assist, { screenshot: SCREENSHOT })).status, "canceled");
  assert.equal(canceled.requests.some(({ method }) => method === "turn/start"), false);
});

test("a model that only accepts text still works, and cannot receive the screenshot", async () => {
  const { assist, requests, advanceClock } = createPipeline({ inputModalities: ["text"] });
  const rejected = await ask(assist, { screenshot: SCREENSHOT });
  assert.equal(rejected.event.error.code, "screenshot_model_unsupported");
  assert.equal(requests.some(({ method }) => method === "thread/start" || method === "turn/start"), false);
  advanceClock();
  assert.equal((await ask(assist)).status, "completed");
  assert.deepEqual(requests.find(({ method }) => method === "turn/start").params.input.map(({ type }) => type), ["text"]);
});

function captureDependencies({ getSources, permission = "granted" }) {
  const bounds = { x: 1200, y: 40, width: 700, height: 500 };
  return {
    desktopCapturer: { getSources },
    screen: {
      getDisplayMatching(receivedBounds) {
        assert.equal(receivedBounds, bounds);
        return { id: 42 };
      }
    },
    window: { getBounds: () => bounds },
    platform: "darwin",
    systemPreferences: {
      getMediaAccessStatus(type) {
        assert.equal(type, "screen");
        return permission;
      }
    }
  };
}

function largeScreenshot() {
  // Valid private APP marker padding keeps the test image near the wire cap.
  const padding = Buffer.alloc(63 * 1024);
  padding.writeUInt16BE(0xffef, 0);
  padding.writeUInt16BE(padding.length - 2, 2);
  const jpeg = Buffer.concat([JPEG.subarray(0, 2), ...Array(6).fill(padding), JPEG.subarray(2)]);
  return PREFIX + jpeg.toString("base64");
}

function createPipeline({
  contextBuilder, inputModalities, beforeThreadReady = () => {}, finalized = true
} = {}) {
  const client = new EventEmitter();
  client.runtimeVersion = "0.144.5";
  const requests = [];
  client.request = async (method, params, { beforeSend } = {}) => {
    beforeSend?.();
    requests.push({ method, params });
    if (method === "account/read") return { account: { type: "chatgpt", email: null, planType: "plus" } };
    if (method === "model/list") return {
      data: [{ id: "gpt-5.6-luna", hidden: false, isDefault: true, inputModalities }]
    };
    if (method === "thread/start") {
      beforeThreadReady({ client });
      return { thread: { id: "thread-1", ephemeral: true } };
    }
    if (method === "turn/start") {
      const route = { threadId: "thread-1", turnId: "turn-1" };
      const item = { id: "message-1", type: "userMessage", content: params.input };
      for (const type of ["item/started", "item/completed"]) {
        client.emit("notification", { method: type, params: { ...route, item } });
      }
      client.emit("notification", {
        method: "turn/completed",
        params: { ...route, turn: {
          id: "turn-1",
          status: "completed",
          items: [{ id: "message-2", type: "agentMessage", text: "Use Friday.", phase: "final_answer" }]
        } }
      });
      return { turn: { id: "turn-1" } };
    }
    assert.fail(`unexpected method ${method}`);
  };
  let now = 1_000;
  const chatGPT = new ChatGPTProvider({ client, workspacePath: "/test" });
  const provider = new ProviderController({ chatGPTProvider: chatGPT, now: () => now, contextBuilder });
  const assist = new AssistController({ provider: createAssistProviderAdapter({ providerController: provider }) });
  provider.setMode("chatgpt");
  provider.startSession("meeting-1");
  assist.startSession("meeting-1");
  if (finalized) assist.ingest({
    type: "final_segment",
    session_id: "meeting-1",
    segment: {
      id: "segment-1",
      revision: 1,
      start_ms: 1000,
      end_ms: 2000,
      text: "Friday works.",
      track: "system",
      partial: false,
      final: true
    }
  });
  return { assist, requests, advanceClock: () => { now += PROVIDER_LIMITS.minRequestIntervalMs; } };
}

function ask(assist, { screenshot, assertCurrent = () => {}, approved = true } = {}) {
  const context = assist.freezeContextForRequest();
  const approval = approved ? { context, disclosureVersion: PROVIDER_DISCLOSURE_VERSION, model: "gpt-5.6-luna", assertCurrent } : undefined;
  return assist.request({ question: "What should I say?" }, { screenshot, approval });
}

test("one image works before finalized speech without unlocking text requests", async () => {
  const { assist, requests } = createPipeline({ finalized: false });
  await assert.rejects(ask(assist), { code: "assist_context_empty" });
  assert.equal((await ask(assist, { screenshot: SCREENSHOT })).status, "completed");
  const turns = requests.filter(({ method }) => method === "turn/start");
  assert.equal(turns.length, 1);
  assert.equal(turns[0].params.input[1].url, SCREENSHOT);
});

test("a text turn also checks meeting authorization at the final write", async () => {
  let valid = true;
  const { assist, requests } = createPipeline({ beforeThreadReady() { valid = false; } });
  const result = await ask(assist, { assertCurrent() { if (!valid) throw new Error("stale frame"); } });
  assert.equal(result.event.error.code, "provider_request_aborted");
  assert.equal(requests.some(({ method }) => method === "turn/start"), false);
});
