import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("the hidden attribute always removes reconciled empty-state content", async () => {
  const styles = await readFile(new URL("../renderer/styles.css", import.meta.url), "utf8");
  assert.match(styles, /\[hidden\]\s*\{\s*display:\s*none\s*!important;/);
});

test("model choices remain legible and the English-only explanation survives the minimum layout", async () => {
  const styles = await readFile(new URL("../renderer/styles.css", import.meta.url), "utf8");
  const html = await readFile(new URL("../renderer/index.html", import.meta.url), "utf8");
  const minimumLayout = styles.slice(
    styles.lastIndexOf("@media (max-width: 799px)")
  );

  assert.ok(minimumLayout.startsWith("@media (max-width: 799px)"));
  assert.match(styles, /\.compact-field\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/s);
  assert.match(html, /id="language-select" aria-describedby="language-help"/);
  assert.match(html, /id="language-help"[^>]*>English is fixed for this model\./);
  assert.doesNotMatch(minimumLayout, /\.field-help/);
});

test("the renderer ships a restrictive inline content security policy", async () => {
  const html = await readFile(new URL("../renderer/index.html", import.meta.url), "utf8");
  assert.match(html, /default-src 'self'/);
  assert.match(html, /script-src 'self'/);
  assert.match(html, /object-src 'none'/);
});

test("the rendered product is English and exposes the functional model, language, and settings controls", async () => {
  const html = await readFile(new URL("../renderer/index.html", import.meta.url), "utf8");

  assert.match(html, /<html lang="en">/);
  assert.match(html, />psiu</);
  assert.match(html, /id="privacy-note"[^>]*>Audio is never saved\./);
  assert.match(html, /id="save-transcript"[^>]*aria-label="Save transcript copy"/);
  assert.match(html, /<dialog id="settings-dialog"/);
  assert.match(html, /id="diarization-toggle"/);
  assert.match(html, /id="translation-toggle"/);
  assert.match(html, /id="translation-status" class="translation-status" hidden/);
  assert.doesNotMatch(html, /id="translation-status"[^>]*aria-live=/);
  assert.match(html, /id="model-select" aria-describedby="model-helper"><\/select>/);
  assert.match(html, /id="choose-transcript-folder"/);
  assert.match(html, /id="autosave-toggle"/);
  assert.match(html, /id="close-behavior-quit"[^>]*value="quit"[^>]*checked/);
  assert.match(html, /id="close-behavior-tray"[^>]*value="tray"/);
  assert.match(html, /id="minimize-to-tray"/);
  assert.match(html, /id="launch-at-startup"/);
  assert.match(html, /These options never start audio capture\./);
  assert.match(html, /id="model-progress"[^>]*aria-live="polite"[^>]*hidden/);
  assert.match(html, /<progress id="model-progress-bar" max="1" aria-labelledby="model-progress-label"><\/progress>/);
  const languageSelect = html.slice(
    html.indexOf('id="language-select"'),
    html.indexOf('</select>', html.indexOf('id="language-select"'))
  );
  assert.deepEqual(
    [...languageSelect.matchAll(/<option value="([^"]+)"/g)].map((match) => match[1]),
    ["auto", "en", "pt"]
  );
  assert.doesNotMatch(html, /<option value="(?:tiny|base|small|medium|turbo|large-v3)/);
  assert.doesNotMatch(html, /Transcri(?:ção|cao)|Configurações|Salvar|Microfone|Áudio da reunião/i);
});

test("the psiu identity is visible in the renderer and wired into desktop packaging", async () => {
  const [html, styles, main, packageJson, mark, theme] = await Promise.all([
    readFile(new URL("../renderer/index.html", import.meta.url), "utf8"),
    readFile(new URL("../renderer/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../main/index.js", import.meta.url), "utf8"),
    readFile(new URL("../../package.json", import.meta.url), "utf8"),
    readFile(new URL("../renderer/assets/mark.svg", import.meta.url), "utf8"),
    readFile(new URL("../renderer/theme.css", import.meta.url), "utf8")
  ]);
  const metadata = JSON.parse(packageJson);
  const packaging = metadata.build;
  assert.equal(metadata.name, "psiu");
  assert.equal(packaging.productName, metadata.name);
  assert.equal(packaging.mac.extendInfo.CFBundleName ?? packaging.productName, packaging.productName);
  const accent = theme.match(/--accent:\s*(#[0-9a-f]{6});/i)[1];
  assert.ok(mark.includes(`stroke="${accent}"`));

  assert.match(html, /<link rel="icon" type="image\/png" href="\.\.\/build\/icon\.png">/);
  assert.match(html, /<img class="app-logo" src="\.\/assets\/mark\.svg" width="36" height="36" alt="">/);
  assert.match(styles, /\.app-logo\s*\{/);
  assert.match(main, /icon: applicationIcon/);
  assert.equal(packaging.win.icon, "desktop/build/icon.ico");
  assert.equal(packaging.mac.icon, "desktop/build/icon.icns");
  assert.equal(packaging.files.includes("desktop/build/icon.png"), true);
});

test("model loading uses honest indeterminate phases and resets when the engine settles", async () => {
  const app = await readFile(new URL("../renderer/app.js", import.meta.url), "utf8");

  assert.match(app, /checking_cache: `Checking \$\{modelLabel\} on this device…`/);
  assert.match(app, /downloading: `Downloading \$\{modelLabel\}…`/);
  assert.match(app, /verifying: `Verifying \$\{modelLabel\}…`/);
  assert.match(app, /preparing_speakers: "Preparing anonymous speaker detection…"/);
  for (const phase of [
    "checking_translation_cache", "downloading_translation", "verifying_translation",
    "converting_translation", "initializing_translation"
  ]) assert.match(app, new RegExp(`${phase}:`));
  assert.match(app, /modelProgressBar\.removeAttribute\("value"\)/);
  assert.match(app, /if \(event\.status === "loading"\) showModelProgress/);
  assert.match(app, /else if \(display\) hideModelProgress\(\)/);
  assert.match(app, /backendSessionStarted = false;\s*eventGate\.clear\(\);\s*hideModelProgress\(\);/);
  assert.doesNotMatch(app, /modelProgressBar\.value|percent.*modelProgress/i);
});

test("the preload exposes narrow transcript and settings operations without a generic write or path API", async () => {
  const preload = await readFile(new URL("../preload/index.cjs", import.meta.url), "utf8");

  for (const method of [
    "cancelStart", "saveCopy", "autoSave", "refreshAutoSave", "getSettings", "updateSettings",
    "chooseTranscriptFolder", "clearTranscriptFolder", "getProviderStatus", "connectChatGPT",
    "cancelChatGPTLogin", "disconnectChatGPT", "onProviderStatusChanged", "openProviderLink",
    "reportTrayState", "onTrayAction"
  ]) {
    assert.match(preload, new RegExp(`\\b${method}:`));
  }
  assert.doesNotMatch(preload, /writeFile|readFile|filePath\s*=>|saveToPath|chooseFile/);
  assert.match(preload, /const TRAY_ACTIONS = new Set\(\["focus-start", "stop"\]\)/);
  assert.match(preload, /const PROVIDER_LINKS = new Set\(\["privacy", "data-controls", "usage"\]\)/);
  assert.doesNotMatch(preload, /connectChatGPT:\s*\([^)]/);
  assert.doesNotMatch(preload, /cancelChatGPTLogin:\s*\([^)]/);
  assert.doesNotMatch(preload, /disconnectChatGPT:\s*\([^)]/);
});

test("ChatGPT assistance is overt, lazy, managed, and renderer-bounded", async () => {
  const [html, app, main, policy, appServer] = await Promise.all([
    readFile(new URL("../renderer/index.html", import.meta.url), "utf8"),
    readFile(new URL("../renderer/app.js", import.meta.url), "utf8"),
    readFile(new URL("../main/index.js", import.meta.url), "utf8"),
    readFile(new URL("../main/provider-policy.js", import.meta.url), "utf8"),
    readFile(new URL("../main/codex-app-server-client.js", import.meta.url), "utf8")
  ]);

  assert.equal(html.indexOf('id="provider-settings-heading"') < html.indexOf('id="app-behavior-settings-heading"'), true);
  assert.match(html, /Optionally use a hosted AI model to help with finalized transcript text\. Local transcription stays separate\./);
  assert.match(html, /<fieldset class="choice-group" aria-describedby="provider-settings-description provider-feedback">/);
  assert.match(html, /id="provider-mode-off"[^>]*value="off"[^>]*checked/);
  assert.match(html, /id="provider-mode-chatgpt"[^>]*value="chatgpt"/);
  assert.match(html, /id="provider-mode-local"[^>]*value="local"[^>]*disabled/);
  assert.match(html, /Local model — coming later/);
  assert.match(html, /Uses your connected ChatGPT plan[^]*?No API key is needed/);
  assert.match(html, /id="connect-chatgpt"[^>]*>Connect ChatGPT</);
  assert.match(html, /id="cancel-chatgpt-login"[^>]*>Cancel sign-in</);
  assert.match(html, /id="disconnect-chatgpt"[^>]*>Sign out</);
  assert.doesNotMatch(html, /<input[^>]*(?:api.?key|password)/i);
  assert.doesNotMatch(html, /Import from clipboard|Remove key|separately billed OpenAI API key/);
  assert.match(html, /id="provider-account-status" role="status" aria-live="polite"/);
  assert.match(html, /does not read your ChatGPT conversations, custom GPTs, apps, or connectors/);
  assert.match(app, /function openSettings\(section\)[^]*?showModal\(\);[^]*?void refreshProviderStatus\(\);/);
  assert.equal((app.match(/bridge\.getProviderStatus\(\)/g) ?? []).length, 1);
  assert.match(app, /providerStatus\?\.runtimeState !== "ready"/);
  assert.match(app, /providerStatus\?\.removable !== true/);
  assert.match(app, /Waiting for ChatGPT sign-in to finish in your browser\./);
  assert.match(app, /providerCard\.hidden = settings\.providerMode !== "chatgpt"[^]*?providerStatus\?\.removable !== true/);
  assert.match(app, /providerStatusPromise = operation\.finally[^]*?renderProviderSettings\(\);\s*return providerStatusPromise;/);
  assert.match(app, /setAttribute\("role", tone === "error" \? "alert" : "status"\)/);
  assert.match(app, /setAttribute\("aria-live", tone === "error" \? "assertive" : "polite"\)/);
  assert.match(app, /providerDisclosureSummary\.textContent = providerStatus\.disclosure\.summary/);
  assert.match(policy, /Analyze screenshot also sends one image/u);
  assert.match(html, /id="provider-model"[^>]*>.*Automatic/u);
  assert.match(app, /persistProviderSettings\(\{\s*providerModel: elements\.providerModel\.value \|\| null/u);

  assert.match(main, /resolveCodexExecutable\(\{/);
  assert.match(main, /path\.join\(app\.getPath\("userData"\), "chatgpt-codex"\)/);
  assert.match(main, /new CodexAppServerClient\(\{/);
  assert.match(main, /new ChatGPTProvider\(\{ client, workspacePath \}\)/);
  assert.match(main, /await providerController\.connectAccount\(\);[^]*?await shell\.openExternal\(login\.authUrl\)/);
  assert.doesNotMatch(main, /meeting-transcriber-openai|openai-credential\.json|importCredential|revokeCredential/);
  assert.match(main, /ipcMain\.handle\("meeting:provider-connect", async \(event, \.\.\.args\)[^]*?args\.length !== 0/);
  assert.match(main, /ipcMain\.handle\("meeting:provider-disconnect", async \(event, \.\.\.args\)[^]*?args\.length !== 0/);
  assert.match(main, /resolveProviderExternalLink\(linkId\)/);
  assert.match(main, /authState: status\.authState/);
  assert.match(main, /removable: status\.removable/);
  assert.doesNotMatch(main, /status\.(?:email|accountId|accessToken|refreshToken)/);
  assert.match(main, /Hosted assistance is optional and must never prevent the local[^]*?providerController = null;/);
  assert.match(appServer, /forced_login_method="chatgpt"/);
  assert.match(appServer, /model_provider="openai"/);
  assert.match(appServer, /cli_auth_credentials_store="keyring"/);
  assert.match(appServer, /mcp_servers=\{\}/);
  assert.match(appServer, /shell_environment_policy\.inherit="none"/);
  for (const capability of ["shell_tool", "unified_exec", "apps", "browser_use", "remote_plugin"]) {
    assert.match(appServer, new RegExp(`"${capability}"`));
  }
  assert.match(appServer, /CODEX_DISABLED_FEATURES\.flatMap\(\(feature\) => \["--disable", feature\]\)/);
});

test("the Copilot composer offers direct per-request actions and keeps Context read-only", async () => {
  const [html, app, styles, main] = await Promise.all([
    readFile(new URL("../renderer/index.html", import.meta.url), "utf8"),
    readFile(new URL("../renderer/app.js", import.meta.url), "utf8"),
    readFile(new URL("../renderer/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../main/index.js", import.meta.url), "utf8")
  ]);

  assert.equal(html.indexOf('id="transcript-heading"') < html.indexOf('id="assist-heading"'), true);
  assert.match(html, /id="assist-heading">Copilot</);
  assert.match(html, /aria-label="Analyze screenshot with ChatGPT"[^>]*title="Send one image/u);
  assert.match(html, /id="assist-question"[^>]*maxlength="1000"/s);
  assert.doesNotMatch(html, /id="(?:assist-consent|screenshot-consent)"/u);
  assert.match(html, />Send to ChatGPT</);
  assert.match(html, /id="workspace-panel-context"[^>]*role="region"[^>]*aria-labelledby="workspace-tab-context"/);
  assert.match(html, /id="inline-context-heading">Finalized transcript</);
  assert.match(html, /id="assist-context-private-summary"/);
  assert.match(html, />Analyze screenshot<\/button>/);
  assert.doesNotMatch(html, /assist-(?:objective|private-context|ephemeral-context)/);

  const sendAssistFunction = app.slice(
    app.indexOf("async function sendAssistRequest"),
    app.indexOf("function createPendingAssistOutput")
  );
  const useContextFunction = app.slice(
    app.indexOf("async function openAssistContextReview"),
    app.indexOf("async function getExactAssistContext")
  );
  const handleAssistFunction = app.slice(
    app.indexOf("function handleAssistEvent"),
    app.indexOf("async function cancelAssistRequest")
  );
  const cancelAssistFunction = app.slice(
    app.indexOf("async function cancelAssistRequest"),
    app.indexOf("function renderAssistMessage")
  );
  const assistStatusFunction = app.slice(
    app.indexOf("function refreshAssistStatus"),
    app.indexOf("function sanitizeAssistStatus")
  );
  const mainAssistStatusFunction = main.slice(
    main.indexOf("async function getRendererAssistStatus"),
    main.indexOf("function buildAssistContextSummary")
  );
  assert.match(app, /bridge\.requestAssist\(\{ question \}, cancelGeneration\)/);
  assert.doesNotMatch(app, /elements\.assistSend\.hidden = Boolean\(assistOutput\)/);
  assert.match(sendAssistFunction, /if \(!question \|\| assistRequestPromise\) return/);
  assert.doesNotMatch(app, /bridge\.requestAssist\(\{[^}]*objective|bridge\.requestAssist\(\{[^}]*ephemeralContext/s);
  assert.doesNotMatch(app, /grantAssistConsent|setAssistConsent\(\{/);
  assert.match(app, /bridge\.getAssistContext\(\)/);
  assert.match(sendAssistFunction, /const context = await getExactAssistContext\(\)/);
  const refreshStatus = sendAssistFunction.indexOf("await Promise.all([refreshAssistStatus({ fresh: true }), screenshot ? audioPermissions.refresh() : null])");
  const cancelAfterStatus = sendAssistFunction.indexOf("attempt.throwIfCanceledBeforeDispatch()", refreshStatus);
  const exactContext = sendAssistFunction.indexOf("await getExactAssistContext()", cancelAfterStatus);
  const cancelAfterContext = sendAssistFunction.indexOf("attempt.throwIfCanceledBeforeDispatch()", exactContext);
  const dispatch = sendAssistFunction.indexOf("attempt.markDispatched()", cancelAfterContext);
  const request = sendAssistFunction.indexOf("bridge.requestAssist({ question }, cancelGeneration)", dispatch);
  const terminalWait = sendAssistFunction.indexOf("await attempt.waitForTerminal()", request);
  assert.equal(
    [refreshStatus, cancelAfterStatus, exactContext, cancelAfterContext, dispatch, request, terminalWait]
      .every((index) => index >= 0),
    true,
    "every assistance request lifecycle marker is present"
  );
  assert.equal(
    refreshStatus < cancelAfterStatus
      && cancelAfterStatus < exactContext
      && exactContext < cancelAfterContext
      && cancelAfterContext < dispatch
      && dispatch < request
      && request < terminalWait,
    true,
    "cancellation is checked after preflight awaits and terminal delivery is awaited after dispatch"
  );
  assert.doesNotMatch(sendAssistFunction, /reviewed|cached|assistContextSnapshot/i);
  assert.doesNotMatch(app, /assistReviewedContext|assistContextSnapshot/);
  assert.match(useContextFunction, /setWorkspaceTab\("context"\);\s*elements\.contextHeading\.focus\(\)/s);
  assert.match(useContextFunction, /const context = await getExactAssistContext\(\);/);
  assert.match(useContextFunction, /if \(assistEventGate\.sessionId === sessionId\) renderAssistContextDialog\(context\)/);
  assert.doesNotMatch(useContextFunction, /requestAssist|requestScreenshotAssist|setAssistConsent/);
  assert.match(app, /formatTimestamp\(segment\.start_ms\).*formatTimestamp\(segment\.end_ms\).*formatAssistSnapshotSpeaker\(segment\)/);
  assert.match(app, /bridge\.onAssistEvent\(handleAssistEvent\)/);
  assert.equal(
    handleAssistFunction.indexOf("if (!attempt || attempt.closed) return")
      < handleAssistFunction.indexOf("assistEventGate.accepts(event)"),
    true,
    "closed or missing attempts reject late events before gate or output mutation"
  );
  assert.equal(
    handleAssistFunction.indexOf("assistEventGate.accepts(event)")
      < handleAssistFunction.indexOf("attempt.bindStarted(event)"),
    true,
    "attempt identity is bound only after the strict event gate accepts start"
  );
  assert.equal(
    handleAssistFunction.indexOf("attempt.acceptTerminal(event)")
      < handleAssistFunction.lastIndexOf("renderAssist()"),
    true,
    "terminal identity is accepted before output mutation and rendering completes in the same task"
  );
  assert.equal(
    cancelAssistFunction.indexOf("attempt?.cancel()")
      < cancelAssistFunction.indexOf("bridge.cancelAssist()"),
    true,
    "renderer-owned preflight cancellation closes before main-process cancellation"
  );
  assert.match(app, /error instanceof AssistTerminalDeliveryTimeoutError[^]*?assistDeliveryBlockedContext = attempt\.context/s);
  assert.match(app, /assistDeliveryBlockedContext\.contextRevision !== next\.contextRevision[^]*?assistDeliveryBlockedContext = null/s);
  assert.equal(
    mainAssistStatusFunction.indexOf("await getRendererProviderStatus()")
      < mainAssistStatusFunction.indexOf("assistController?.getContextSnapshot()"),
    true,
    "main snapshots Assist context after the awaited provider read"
  );
  assert.match(assistStatusFunction, /assistStatusGate\.accepts\(identity, result\.assist\?\.sessionId\)[^]*?applyAssistStatus/s);
  assert.match(assistStatusFunction, /scheduleAssistStatusRefresh\(\)[^]*?assistStatusGate\.invalidate\(\)[^]*?setTimeout/s);
  assert.match(app, /function beginAssistMeeting\(sessionId\)[^]*?assistStatusGate\.transition\(sessionId\)[^]*?refreshAssistStatus\(\)/s);
  assert.match(app, /function beginAssistMeeting\(sessionId\)[^]*?supersedeAssistRequestForMeetingTransition\(\)[^]*?assistStatusGate\.transition\(sessionId\)/s);
  assert.match(app, /function endAssistMeeting\(sessionId\)[^]*?supersedeAssistRequestForMeetingTransition\(\)[^]*?assistStatusGate\.transition\(null\)/s);
  assert.match(sendAssistFunction, /const meetingIdentity = assistStatusGate\.capture\(\)/);
  assert.match(sendAssistFunction, /catch \(error\)[^]*?assistStatusGate\.isSameSession\(meetingIdentity\)[^]*?if \(!ownsCurrentMeeting\) return/s);
  assert.match(sendAssistFunction, /finally[^]*?const ownsAttempt = assistRequestAttempt === attempt[^]*?if \(assistStatusGate\.isSameSession\(meetingIdentity\)\)[^]*?refreshAssistStatus\(\{ fresh: true \}\)/s);
  assert.match(app, /bridge\.onAssistShortcut\(\(\) => void revealAssist\(\{ focusQuestion: true \}\)\)/);
  assert.match(app, /if \(event\.channel === "suggestion"\) assistOutput\.suggestion \+= event\.delta/);
  assert.match(app, /does not promote provider-generated classifications to\s*\/\/ meeting facts\./s);
  assert.match(app, /assistOutput\.contextSnapshot\.segments/);
  assert.match(app, /Local transcription continues normally\./);
  assert.doesNotMatch(app, /transcript\.(?:reconcile|replace|restore|reset)\([^)]*assist/i);

  assert.match(app, /function isEditableShortcutTarget\(target\)/);
  assert.match(app, /\["INPUT", "TEXTAREA", "SELECT"\]\.includes\(target\.tagName\)/);
  assert.match(app, /target\.closest\("\[contenteditable\]:not\(\[contenteditable='false'\]\)"\)/);
  assert.match(app, /!event\.target\?\.closest\?\.\("dialog"\)/);
  assert.match(styles, /\.assist-panel,\s*\.debrief-panel\s*\{/);
  assert.doesNotMatch(styles, /\.assist-progress-mark\s*\{[^}]*animation:/);
});

test("selected settings drive start, successful stop precedes autosave, and failed starts restore transcript aliases", async () => {
  const app = await readFile(new URL("../renderer/app.js", import.meta.url), "utf8");
  const startFunction = app.slice(app.indexOf("async function startSession"), app.indexOf("function stopSession"));
  const stopFunction = app.slice(app.indexOf("async function performStop"), app.indexOf("async function interruptSession"));

  assert.match(startFunction, /bridge\.start\(\{\s*model: settings\.model,\s*language: settings\.language,\s*diarization: settings\.diarization,\s*translation: settings\.translation/s);
  assert.match(startFunction, /const previousTranscript = transcript\.snapshot\(\)/);
  assert.match(startFunction, /transcript\.reset\(\)/);
  assert.match(startFunction, /transcript\.restore\(previousTranscript\)/);
  const backendStop = stopFunction.indexOf("await bridge.stop()");
  const autoSave = stopFunction.indexOf("saveFinalTranscriptAutomatically()");
  const clearGeneration = stopFunction.indexOf("eventGate.clear()");
  assert.equal(backendStop < autoSave, true);
  assert.equal(autoSave < clearGeneration, true);
  assert.match(stopFunction, /await new Promise\(\(resolve\) => setTimeout\(resolve, 0\)\)/);
  assert.match(stopFunction, /await settleSpeakerRenameBeforeTransition\(\)/);
  assert.match(stopFunction, /stopCompleted = Boolean\(result\?\.ok\)/);
  assert.match(stopFunction, /if \(stopCompleted\) \{[^]*?setTimeout\(resolve, 0\)/);
  assert.match(stopFunction, /result\?\.ok && result\?\.successful !== false/);
  assert.match(stopFunction, /if \(stoppedSuccessfully && !pendingStopFailure && !stopError && transcript\.hasFinalized\(\)\)/);
  assert.match(stopFunction, /result\?\.successful === false[^]*?stopError = new MeetingUiError\(\s*"incomplete_transcript"/);
  assert.match(stopFunction, /result\?\.message \|\| "The transcript did not finalize completely\. Review the visible text; Save copy exports completed segments only\."/);
  assert.match(app, /if \(failure && !pendingStopFailure\) pendingStopFailure = failure;/);
  assert.match(app, /pendingStopFailure = null;/);
  assert.match(app, /button\.disabled = isSpeakerEditingLocked\(\)/);
  assert.match(app, /querySelectorAll\("\.speaker-label-button"\)[^]*?button\.disabled = isSpeakerEditingLocked\(\)/);
  assert.match(app, /function beginSpeakerRename\(segment\) \{\s*if \(isSpeakerEditingLocked\(\)\) return;/);
  assert.match(app, /return \["starting", "stopping"\]\.includes\(state\.phase\) \|\| autoSaveRefreshPending > 0/);
  assert.match(app, /event\.key === "Enter"/);
  assert.match(app, /event\.key === "Escape"/);
  assert.match(startFunction, /await autoSaveRefreshQueue\.whenIdle\(\)/);
  assert.match(app, /autoSaveRefreshQueue\.enqueue\(\(\) => bridge\.refreshAutoSave\(markdown\)\)/);
  assert.match(app, /async function stopForClose\(\)[^]*?await autoSaveRefreshQueue\.whenIdle\(\);\s*await settingsOperationPromise;/);
  assert.match(app, /elements\.action\.disabled = presentation\.disabled[^]*?!settingsReady[^]*?settingsBusy[^]*?autoSaveRefreshPending > 0[^]*?!modelCatalog/);
  assert.match(app, /if \(startPromise \|\| settingsBusy \|\| autoSaveRefreshPending > 0\) return startPromise;/);
  assert.match(app, /bridge\.reportTrayState\(\{ state: nextState \}\)/);
  assert.match(app, /onActivityChange: \(\) => renderSession\(\)/);
  assert.match(app, /deriveTrayState\(\{\s*phase: state\.phase,\s*captureActive: capture\.active,\s*settingsReady,\s*engineReady: isEngineSetupReady\(\),\s*catalogReady: Boolean\(modelCatalog\)/s);
  assert.match(app, /reportTrayState\(capture\.active \? "transcribing" : "stopped"\)/);
  assert.match(app, /if \(action === "focus-start"\)[^]*?elements\.action\.focus\(\)/);
  assert.doesNotMatch(app, /if \(action === "focus-start"\)[^]*?elements\.action\.click\(\)/);
  assert.match(app, /let settingsOperationPromise = Promise\.resolve\(\)/);
  assert.match(app, /function persistSettings\(patch\) \{\s*return runSettingsOperation/);
  assert.match(app, /function runSettingsOperation\(task\)[^]*?settingsBusy = true;\s*renderSession\(\);[^]*?settingsOperationPromise = operation\.then/);
  assert.match(app, /selectedModel\?\.languageMode === "english_only"/);
  assert.doesNotMatch(app, /endsWith\("\.en"\)/);
  assert.match(app, /Brazilian Portuguese translation available\./);
  assert.match(app, /node\.removeAttribute\("aria-label"\)/);
});

test("late translations render without announcing another final or refreshing Assist", async () => {
  const app = await readFile(new URL("../renderer/app.js", import.meta.url), "utf8");
  const handler = app.slice(
    app.indexOf("function handleBackendEvent"),
    app.indexOf("function renderSession")
  );
  const translationBranch = handler.slice(
    handler.indexOf('if (event.type === "segment_translation")'),
    handler.indexOf('if (event.type === "warning"')
  );

  assert.match(translationBranch, /eventGate\.accepts\(event\)/);
  assert.match(translationBranch, /transcript\.reconcile\(event\)/);
  assert.match(translationBranch, /renderTranscript\(\)/);
  assert.doesNotMatch(translationBranch, /announceFinalSegment|scheduleAssistStatusRefresh/);
  assert.match(handler, /event\.code === "translation_backpressure"[^]*?showTranslationWarning\(issue\.message\)/s);
});

test("main owns transcript destinations, resets autosave only after backend start, and unlocks after stop failure", async () => {
  const main = await readFile(new URL("../main/index.js", import.meta.url), "utf8");
  const startHandler = main.slice(main.indexOf('ipcMain.handle("meeting:start"'), main.indexOf('ipcMain.handle("meeting:audio"'));
  const stopHandler = main.slice(main.indexOf('ipcMain.handle("meeting:stop"'), main.indexOf('ipcMain.handle("meeting:copy"'));

  assert.equal(startHandler.indexOf("await backend.startSession") < startHandler.indexOf("resetCurrentAutoSavePath()"), true);
  assert.match(main, /const window = event\.sender === settingsWindow\?\.webContents \? settingsWindow : mainWindow;\s*const result = await dialog\.showOpenDialog\(window, \{\s*title: "Choose transcript folder",\s*properties: \["openDirectory", "createDirectory"\]/s);
  assert.match(main, /showSaveDialog\(mainWindow/);
  assert.doesNotMatch(main, /ipcMain\.handle\([^\n]+filePath/);
  assert.match(stopHandler, /catch \(error\) \{\s*\/\/[^\n]*\n[^]*?meetingInProgress = false;[^]*?successfulStop = false;/);
  assert.match(stopHandler, /successfulStop = hadMeeting && lastSessionStopReason === "stopped"/);
  assert.match(stopHandler, /successful: successfulStop/);
  assert.match(main, /function incompleteStopMessage\(reason\)/);
  assert.match(main, /const RENDERER_CLOSE_READY_TIMEOUT_MS = STOP_TIMEOUT_MS \+ 30_000;/);
  assert.match(main, /return finalizeCloseLifecycle\(\{/);
  assert.match(main, /app\.requestSingleInstanceLock\(\)/);
  assert.match(main, /isHiddenLaunch\(process\.argv\)/);
  assert.match(main, /createTrayController\(\{/);
  assert.match(main, /Never advertise Ready during that bootstrap gap\.[^]*?trayController\.setState\("preparing"\)/);
  assert.match(main, /getWindowCloseAction\(\{/);
  assert.match(main, /function createSettingsWindow\(\) \{\s*if \(settingsWindow && !settingsWindow\.isDestroyed\(\)\) return settingsWindow;/);
  assert.match(main, /function showMainWindow[^]*?if \(!desktopBootstrapReady \|\| !overlayController\) return;\s*overlayController\.show\(\{ focus: true \}\)/);
  const bootstrap = main.slice(main.indexOf("app.whenReady().then"), main.indexOf('app.on("window-all-closed"'));
  assert.equal(bootstrap.indexOf("registerIpc()") < bootstrap.indexOf("desktopBootstrapReady = true"), true);
  assert.equal(bootstrap.indexOf("createApplicationTray()") < bootstrap.indexOf("desktopBootstrapReady = true"), true);
  assert.equal(bootstrap.indexOf("desktopBootstrapReady = true") < bootstrap.indexOf("createSettingsWindow()"), true);
  assert.match(main, /stopBackend: async \(\) => \{[^]*?finally \{[^]*?meetingInProgress = false;[^]*?successfulStop = false;[^]*?resetCurrentAutoSavePath\(\);/);
});

test("window close cancels and stops capture before waiting for a delayed start", async () => {
  const app = await readFile(new URL("../renderer/app.js", import.meta.url), "utf8");
  const closeHandler = app.indexOf("async function stopForClose() {");
  const cancel = app.indexOf("startGate.cancelAll();", closeHandler);
  const cancelBackend = app.indexOf("bridge.cancelStart()", closeHandler);
  const stop = app.indexOf("const captureStopPromise = capture.stop()", closeHandler);
  const awaitCancelBackend = app.indexOf("await cancelStartPromise", closeHandler);
  const wait = app.indexOf("if (startPromise) await startPromise", closeHandler);

  assert.notEqual(closeHandler, -1);
  assert.equal(cancel > closeHandler, true);
  assert.equal(cancelBackend > cancel, true);
  assert.equal(stop > cancelBackend, true);
  assert.equal(awaitCancelBackend > stop, true);
  assert.equal(wait > awaitCancelBackend, true);
  assert.match(app, /capture\.start\(startResult\.sources, \{ signal: startSignal, sessionId: assistSessionId \}\)/);
});

test("the workspace keeps recording permission separate, assistance optional, and overlay hooks optional", async () => {
  const [html, app, styles] = await Promise.all([
    readFile(new URL("../renderer/index.html", import.meta.url), "utf8"),
    readFile(new URL("../renderer/app.js", import.meta.url), "utf8"),
    readFile(new URL("../renderer/styles.css", import.meta.url), "utf8")
  ]);

  assert.match(html, /class="capture-ribbon" aria-label="Transcription controls"/);
  assert.match(html, /id="ribbon-elapsed"[^>]*datetime="PT0S"/);
  assert.match(app, /elements\.ribbonElapsed\.textContent = \[hours, minutes, seconds\]/);
  assert.match(html, /Make sure everyone knows you are transcribing and has given permission\./);
  assert.match(html, /<dialog id="session-consent-dialog"[^>]*aria-labelledby="session-consent-title"/);
  assert.match(html, />Start local transcription\?<\/h2>/);
  assert.match(html, />I have permission — start</);
  assert.doesNotMatch(html.slice(html.indexOf('id="session-consent-dialog"')), /id="screenshot-shortcut-enabled"/);
  assert.match(app, /else if \(!state\.active\) void openSessionConsent\(\);/);
  assert.match(app, /function confirmSessionConsent\(\) \{\s*closeSessionConsent\(\);\s*void beginStartSession\(\);/s);
  assert.match(app, /sessionConsentDialog\.addEventListener\("close"[^]*?returnTarget\.focus\(\)/s);

  assert.match(html, /role="group" aria-label="Meeting views"/);
  for (const view of ["copilot", "context", "debrief"]) {
    assert.match(html, new RegExp(`id="workspace-tab-${view}"[^>]*aria-expanded="false"[^>]*aria-controls="workspace-panel-${view}"`));
    assert.match(html, new RegExp(`id="workspace-panel-${view}"[^>]*role="region"[^>]*hidden`));
  }
  assert.match(app, /event.key === "Escape" && activeWorkspaceTab/);
  assert.match(app, /opener\?\.focus\(\)/);
  assert.match(html, /Generated on this device/);
  assert.match(html, /The debrief uses finalized original text\. Portuguese translations stay in the transcript\./);
  assert.match(app, /function prefillCopilotQuestion\(value\)[^]*?elements\.assistQuestion\.value = value\.slice[^]*?handleAssistQuestionInput\(\)[^]*?elements\.assistQuestion\.focus\(\)/s);
  const prefillFunction = app.slice(app.indexOf("function prefillCopilotQuestion"), app.indexOf("function checkEngineSetup"));
  assert.doesNotMatch(prefillFunction, /requestAssist\(|setAssistConsent\(/);
  assert.match(app, /const copilotActions = \["screenshotAssist", "cancelAssist"\]/);

  assert.match(html, /id="toggle-overlay"[^>]*aria-label="Show companion"[^>]*hidden/);
  assert.match(app, /overlayStatus\?\.visible \? "Hide overlay" : "Show overlay"/);
  assert.match(html, /id="overlay-settings-section"[^>]*hidden/);
  assert.match(app, /function hasOverlayBridge\(\) \{\s*return typeof bridge\?\.getOverlayStatus === "function";/s);
  assert.match(app, /typeof bridge\?\.onOverlayStatus === "function"/);
  assert.match(app, /\["showOverlay", "hideOverlay", "resetOverlay", "retryOverlayShortcuts", "resetOverlayShortcuts"\]/);
  assert.match(app, /const status = value\?\.status && typeof value\.status === "object" \? value\.status : value;/);
  assert.match(app, /Array\.isArray\(status\.shortcuts\?\.shortcuts\)/);
  assert.match(app, /shortcut\.available === true \|\| shortcut\.registered === true \|\| shortcut\.state === "registered"/);
  const shortcutFormatter = app.slice(
    app.indexOf("function formatShortcutAccelerator"),
    app.indexOf("function renderOverlaySettings")
  );
  const formatShortcut = runInNewContext(shortcutFormatter + "\nformatShortcutAccelerator", {
    document: { documentElement: { classList: { contains: (name) => name === "macos" } } }
  });
  assert.match(formatShortcut("CommandOrControl+Shift+Y"), /^(?:Cmd|Ctrl\/Cmd)\+Shift\+Y$/);
  assert.match(app, /elements\.overlayDisclosure\.textContent = overlayStatus\?\.disclosure\?\.body/);
  assert.match(app, /let overlayFeedback = null;/);
  assert.match(app, /elements\.overlayStatus\.textContent = overlayFeedback\?\.message \?\? statusMessage;/);
  assert.match(app, /function setOverlayFeedback\(message, tone = "error"\)/);
  assert.match(app, /function clearOverlayFeedback\(\)/);
  assert.doesNotMatch(app, /catch \(error\) \{\s*elements\.overlayStatus\.textContent =/s);
  const overlaySettingsUpdate = app.slice(
    app.indexOf("async function updateOverlaySettingsFromForm"),
    app.indexOf("async function runOverlayAction")
  );
  assert.match(overlaySettingsUpdate, /bridge\.acknowledgeOverlayPrivateMode\(\{[^]*?version: overlayStatus\.disclosure\.version[^]*?\}\)/s);
  assert.ok(
    overlaySettingsUpdate.indexOf("acknowledgeOverlayPrivateMode")
      < overlaySettingsUpdate.indexOf("updateOverlaySettings({ mode, opacity })")
  );
  assert.match(overlaySettingsUpdate, /const opacity = mode === "private" \? Number\(elements\.overlayOpacity\.value\) \/ 100 : 1;/);
  assert.match(app, /bridge\.updateOverlaySettings\(\{ mode, opacity \}\)/);
  assert.match(html, /id="overlay-opacity"[^>]*min="60"[^>]*max="100"[^>]*step="5"/);
  assert.match(app, /Math\.max\(0\.6, opacityValue\)/);
  assert.match(html, /private mode is not stealth/i);

  const settings = html.slice(html.indexOf('<dialog id="settings-dialog"'), html.indexOf('<dialog id="local-delete-dialog"'));
  assert.match(settings, /id="meeting-setup-heading"/);
  assert.doesNotMatch(html, /id="audio-permissions-dialog"/);
  assert.match(settings, /id="permission-system-row"[^]*?id="permission-microphone-row"[^]*?id="permission-screen-row"[^]*?id="provider-settings-heading"/);
  assert.match(settings, /id="source-system"/);
  assert.match(settings, /id="provider-disclosure-summary"/);
  const composer = html.slice(html.indexOf('id="assist-panel"'), html.indexOf('id="workspace-panel-context"'));
  assert.match(composer, /id="screenshot-received"/);
  assert.doesNotMatch(composer, /<select|type="checkbox"|<details/);
  assert.match(settings, /id="meeting-profile-select"/);
  assert.match(settings, /id="screenshot-shortcut-enabled"/);
  assert.doesNotMatch(composer, /provider-disclosure-summary|assist-request-preview|provider-policy-version/);
  assert.match(styles, /@media \(max-width: 799px\)[^]*?\.transcript-panel \{ display: none;/s);
});
