import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const script = readFileSync(new URL('../handoff-content.js', import.meta.url), 'utf8');
const warning = "You've reached the maximum length for this conversation. You can keep talking by starting a new chat.";
const path = '/g/g-p-6818bc97551c8191865a07d09f7b3678-1hood/c/6add53d9-4c88-83ed-a57d-6a602a257293';

function mount(initialWarning, previous = null, active = false, draft = '', screenText = warning, hasNative = true, precedingText = '', unrelatedEditorText = '', hasAttachment = false, retryRecord = null, hangStart = false, statusRecord = null, sourceModelLabel = '6 Extra High', hasAlert = true) {
  let visible = active;
  let focused = active;
  let reachedLimit = initialWarning;
  let button = null;
  let clickButton = null;
  let continuationButton = null, continuationClick = null;
  const opens = [];
  let assignedUrl = null, assignments = 0;
  let heldStart = null;
  let confirmRecovery = false, confirmationCount = 0;
  const sent = [];
  const events = new Map();
  const timers = new Map();
  const storage = new Map();
  if (retryRecord) storage.set('hstry.takeover.retryAfterReload', JSON.stringify(retryRecord));
  let nextTimer = 0;
  let observer;
  let observing = false;
  let notice = null;
  const panel = {
    get textContent() { return screenText; },
    get innerText() { return screenText.replace('errorStart', 'error\nStart'); },
    parentElement: null,
  };
  const warningAlert = {
    get textContent() { return screenText; },
    getBoundingClientRect: () => ({ width: 450, height: 65 }),
  };
  const native = {
    textContent: 'Start new chat',
    parentElement: panel,
    insertAdjacentElement(_position, element) { button = element; },
  };
  const document = {
    body: { get textContent() { return reachedLimit ? precedingText + screenText : ''; },
      append(element) {
        if (element.id === 'hstry-continue-chat') button = element;
        if (element.id === 'hstry-open-continuation') continuationButton = element;
        if (element.id === 'hstry-takeover-feedback') notice = element;
      } },
    get visibilityState() { return visible ? 'visible' : 'hidden'; },
    hasFocus: () => focused,
    getElementById(id) { return id === 'hstry-continue-chat' ? button :
      id === 'hstry-open-continuation' ? continuationButton :
      id === 'hstry-takeover-feedback' ? notice : null; },
    querySelector: query => query === 'button[aria-label="Select ChatGPT model"]'
      ? (sourceModelLabel ? { innerText: sourceModelLabel, disabled: false } : null)
      : hasAttachment ? {} : null,
    querySelectorAll(query) {
      if (query === 'button, a') return hasNative ? [native] : [];
      if (query === '[role="alert"]') return reachedLimit && hasAlert ? [warningAlert] : [];
      if (query === 'input[type="file"]') return hasAttachment ? [{ files: [{}] }] : [];
      if (query.startsWith('#prompt-textarea')) {
        const field = text => ({
          textContent: text, hasAttribute: () => false,
          getBoundingClientRect: () => ({ width: 350, height: 45 }),
        });
        return [
          ...(unrelatedEditorText && query.includes(', [contenteditable="true"][role="textbox"]')
            ? [field(unrelatedEditorText)] : []),
          ...(draft ? [field(draft)] : []),
        ];
      }
      return [];
    },
    createElement() {
      return {
        style: {}, dataset: {}, disabled: false, setAttribute() {},
        querySelector() { return null; },
        replaceChildren(...nodes) { this.children = nodes; this.textContent = nodes.map(node => node.textContent).join(''); },
        remove() { if (notice === this) notice = null; },
        addEventListener(type, handler) {
          if (type === 'click') {
            if (this.id === 'hstry-open-continuation') continuationClick = handler;
            else if (this.id === 'hstry-continue-chat') clickButton = handler;
            else this.onClick = handler;
          }
        },
      };
    },
    addEventListener(type, handler) { events.set(type, handler); },
  };
  const location = { pathname: path, get href() { return 'https://chatgpt.com' + this.pathname; },
    reload() { throw Error('reload unexpected'); },
    assign(url) { assignedUrl = url; assignments++; } };
  const context = {
    document, location, URL,
    confirm() { confirmationCount++; return confirmRecovery; },
    addEventListener(type, handler) { events.set(`window:${type}`, handler); },
    chrome: {
      runtime: {
        id: 'hstry-extension',
        getManifest: () => ({ version: '0.4.38' }),
        lastError: null,
        onMessage: { addListener() {} },
        sendMessage(message, done) {
          if (message.type === 'HSTRY_TAKEOVER_STATUS') {
            queueMicrotask(() => done({ ok: true, found: !!statusRecord, ...statusRecord }));
            return;
          }
          if (message.type === 'HSTRY_TAKEOVER_OPEN') {
            opens.push(message);
            queueMicrotask(() => done({ ok: true, reused: true, tabId: 77 }));
            return;
          }
          sent.push(message);
          const reply = () => done({ ok: true, tabId: 600,
            landingUrl: 'https://chatgpt.com/g/g-p-6818bc97551c8191865a07d09f7b3678-1hood',
            sourceUrl: 'https://chatgpt.com' + path,
            intentToken: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee' });
          if (hangStart && message.type === 'HSTRY_TAKEOVER_START') { heldStart = reply; return; }
          queueMicrotask(reply);
        },
      },
    },
    sessionStorage: {
      getItem(key) { return storage.get(key) ?? null; },
      setItem(key, value) { storage.set(key, value); },
      removeItem(key) { storage.delete(key); },
    },
    setTimeout(callback) { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval() { return 1; }, clearInterval() {},
    MutationObserver: class {
      constructor(callback) { observer ||= callback; }
      observe() { observing = true; }
      disconnect() { observing = false; }
    },
  };
  context.window = context;
  context.window.top = context;
  if (previous) context.window.__hstryOneclickInstalled = previous;
  vm.runInNewContext(script, context, { filename: 'handoff-content.js' });
  const flush = () => {
    const pending = [...timers.values()];
    timers.clear();
    pending.forEach(callback => callback());
  };
  return {
    sent, opens,
    allowRecovery() { confirmRecovery = true; },
    get confirmationCount() { return confirmationCount; },
    get sourceIntent() { return storage.get('hstry.takeover.sourceIntent'); },
    get notice() { return notice; },
    get continuationButton() { return continuationButton; },
    clickContinuation() { continuationClick?.(); },
    get assignedUrl() { return assignedUrl; },
    get assignments() { return assignments; },
    releaseStart() { heldStart?.(); },
    setDraft(value) { draft = value; },
    setAttachment(value) { hasAttachment = value; },
    get button() { return button; },
    flush, mutate() { if (observing) observer(); },
    redrawPanel() { button = null; if (observing) observer(); },
    focus() { visible = true; focused = true; events.get('window:focus')?.(); },
    setLimited(value = true) { reachedLimit = value; },
    setPath(value) { location.pathname = value; },
    submitByClick(trusted = true) {
      events.get('click')({ isTrusted: trusted, target: { closest: selector =>
        selector.includes('send-button') ? {} : null } });
    },
    submitByEnter(trusted = true, writingBlock = false) {
      events.get('keydown')({
        isTrusted: trusted, key: 'Enter', shiftKey: false, ctrlKey: false, metaKey: false,
        altKey: false, isComposing: false,
        target: { closest: selector => writingBlock
          ? (selector.includes(', [contenteditable="true"][role="textbox"]') ? {} : null)
          : (selector.includes('data-composer-markdown') ? {} : null) },
      });
    },
    manualClick() { clickButton({ preventDefault() {} }); },
    serverError(detail) {
      events.get('window:hstry:conversation-too-large')?.({ detail });
    },
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

const existing = mount(true);
existing.flush();
await tick();
assert.ok(existing.button, 'old expired chat retains a button');
assert.equal(existing.sent.length, 0, 'opening old expired chat must not create a new chat');
existing.manualClick();
await tick();
assert.equal(existing.sent.length, 1);
assert.equal(existing.sent[0].automatic, false);
assert.equal(existing.assignedUrl,
  'https://chatgpt.com/g/g-p-6818bc97551c8191865a07d09f7b3678-1hood',
  'source tab itself navigates only after the START reply');
assert.equal(JSON.parse(existing.sourceIntent).sourceUrl, 'https://chatgpt.com' + path,
  'source tab must record exact initiating chat before navigation');
assert.equal(JSON.parse(existing.sourceIntent).token,
  'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  'destination poll must be bound to the source-initiated token');

const modelScoped = mount(true, null, false, '', warning, true, '', '', false, null, false, null, '6 Extra High');
modelScoped.flush();
await tick();
modelScoped.manualClick();
await tick();
assert.equal(JSON.parse(modelScoped.sourceIntent).modelLabel, '6 Extra High',
  'destination model must be pinned to Extra High');

const mediumSource = mount(true, null, false, '', warning, true, '', '',
  false, null, false, null, '6 Medium');
mediumSource.flush();
await tick();
mediumSource.manualClick();
await tick();
assert.equal(mediumSource.sent.length, 1,
  'a Medium source still starts one original handoff');
assert.equal(JSON.parse(mediumSource.sourceIntent).modelLabel, '6 Extra High',
  'a Medium source must require Extra High automatically in its child');

const missingModel = mount(true, null, false, '', warning, true, '', '', false,
  null, false, null, '');
missingModel.flush();
await tick();
missingModel.manualClick();
await tick();
assert.equal(missingModel.sent.length, 0, 'missing source model must not start a handoff');
assert.equal(missingModel.assignedUrl, null, 'missing model cannot create a destination');
assert.match(missingModel.notice?.textContent || '', /select the required ChatGPT model/i);
missingModel.notice.children[1].onClick({ stopPropagation() {} });
assert.equal(missingModel.notice, null, 'notice must be dismissible');
missingModel.manualClick();
await tick();
assert.equal(missingModel.notice, null, 'dismissed identical warning must not reappear');

const expiringNotice = mount(true, null, false, '', warning, true, '', '', false,
  null, false, null, '');
expiringNotice.flush();
await tick();
expiringNotice.manualClick();
await tick();
assert.ok(expiringNotice.notice, 'safety warning is shown');
expiringNotice.flush();
assert.equal(expiringNotice.notice, null, 'notice must expire without user input');

// ChatGPT's current limit banner is plain text, not a 'Start new chat' link.
const bannerOnly = mount(true, null, true, '', warning, false);
bannerOnly.flush();
await tick();
assert.ok(bannerOnly.button, 'plain-text limit banner must expose HSTRY');
assert.equal(bannerOnly.sent.length, 1, 'foreground native limit auto-continues once');
assert.equal(bannerOnly.sent[0].automatic, true);
bannerOnly.redrawPanel();
bannerOnly.flush();
await tick();
assert.equal(bannerOnly.sent.length, 1, 'banner rerender cannot duplicate START');
const noWarningNoLink = mount(false, null, true, '', warning, false);
noWarningNoLink.flush();
await tick();
assert.equal(noWarningNoLink.sent.length, 0, 'no visible limit cannot auto-continue');
const inactiveBanner = mount(true, null, false, '', warning, false);
inactiveBanner.flush();
await tick();
assert.ok(inactiveBanner.button, 'inactive full chat still offers manual recovery');
assert.equal(inactiveBanner.sent.length, 0, 'background chat must not auto-start');
const quotedWarning = mount(true, null, true, '', warning, false,
  '', '', false, null, false, null, '6 Extra High', false);
quotedWarning.flush();
await tick();
assert.equal(quotedWarning.button, null, 'quoted warning without native alert must not trigger');
assert.equal(quotedWarning.sent.length, 0, 'quoted warning must not auto-start');

const terminal = mount(true, null, true, '', 'Unknown error Start new chat');
terminal.flush();
await tick();
assert.ok(terminal.button, 'native Unknown error panel must offer HSTRY recovery');
assert.equal(terminal.sent.length, 0, 'generic errors must not auto-open a new chat');
terminal.manualClick();
await tick();
assert.equal(terminal.sent.length, 1, 'manual recovery uses existing HSTRY takeover');
assert.equal(terminal.sent[0].automatic, false, 'error takeover requires an explicit click');
terminal.redrawPanel();
terminal.flush();
await tick();
assert.equal(terminal.sent.length, 1, 're-render cannot auto-repeat error takeover');

// Real ChatGPT renders separate text elements with no separator in DOM textContent.
// E.g. textContent='Unknown errorStart new chat', innerText='Unknown error\nStart new chat'.
const realPanel = mount(true, null, true, '', 'Unknown errorStart new chat');
realPanel.flush();
await tick();
assert.ok(realPanel.button, 'real adjacent DOM text must expose manual HSTRY recovery');
assert.equal(realPanel.sent.length, 0, 'generic errors must not launch automatically');

// ChatGPT may join the previous message with the error panel in body.textContent.
const adjacentPreviousMessage = mount(true, null, true, '', 'Unknown errorStart new chat', true, 'keep going');
adjacentPreviousMessage.flush();
await tick();
assert.ok(adjacentPreviousMessage.button,
  'recovery button must appear when previous message directly precedes native error');
assert.equal(adjacentPreviousMessage.sent.length, 0,
  'generic errors must still require a manual click');

// A writing block is editable but is not the ChatGPT message composer.
const separateWritingBlock = mount(true, null, true, '', 'Unknown errorStart new chat',
  true, '', 'Agent Handoff: a long document already in the conversation');
separateWritingBlock.flush();
await tick();
separateWritingBlock.manualClick();
await tick();
assert.equal(separateWritingBlock.sent.length, 1,
  'a separate writing block must not prevent continuing with an empty composer');

// A fresh, trusted message whose response displays the native terminal panel
// should recover automatically; stale errors remain manual above.
const freshTerminal = mount(false, null, true, '', 'Unknown errorStart new chat');
freshTerminal.flush();
freshTerminal.submitByClick();
freshTerminal.setLimited();
freshTerminal.mutate();
freshTerminal.flush();
await tick();
assert.ok(freshTerminal.button, 'new terminal error exposes recovery');
assert.equal(freshTerminal.sent.length, 1, 'fresh terminal error auto-continues once');
assert.equal(freshTerminal.sent[0].automatic, true);
freshTerminal.redrawPanel();
freshTerminal.flush();
await tick();
assert.equal(freshTerminal.sent.length, 1, 'error-panel redraw cannot create a second continuation');

const freshKeyboardTerminal = mount(false, null, true, '', 'Unknown errorStart new chat');
freshKeyboardTerminal.flush();
freshKeyboardTerminal.submitByEnter();
freshKeyboardTerminal.setLimited();
freshKeyboardTerminal.mutate();
freshKeyboardTerminal.flush();
await tick();
assert.equal(freshKeyboardTerminal.sent.length, 1, 'trusted Enter submission auto-recovers');

const programmaticTerminal = mount(false, null, true, '', 'Unknown errorStart new chat');
programmaticTerminal.flush();
programmaticTerminal.submitByClick(false);
programmaticTerminal.setLimited();
programmaticTerminal.mutate();
programmaticTerminal.flush();
await tick();
assert.ok(programmaticTerminal.button, 'programmatic send keeps manual recovery');
assert.equal(programmaticTerminal.sent.length, 0, 'programmatic HSTRY send cannot start a recovery loop');

const writingBlockEnter = mount(false, null, true, '', 'Unknown errorStart new chat');
writingBlockEnter.flush();
writingBlockEnter.submitByEnter(true, true);
writingBlockEnter.setLimited();
writingBlockEnter.mutate();
writingBlockEnter.flush();
await tick();
assert.equal(writingBlockEnter.sent.length, 0, 'writing-block Enter is not a ChatGPT submission');

const draftOnError = mount(false, null, true, 'unsent text', 'Unknown errorStart new chat');
draftOnError.flush();
draftOnError.submitByClick();
draftOnError.setLimited();
draftOnError.mutate();
draftOnError.flush();
await tick();
assert.ok(draftOnError.button && !draftOnError.button.disabled,
  'unsafe automatic attempt preserves the manual button');
assert.equal(draftOnError.sent.length, 0, 'actual unsent draft prevents automatic navigation');

const attachedTerminal = mount(false, null, true, '', 'Unknown errorStart new chat',
  true, '', '', true);
attachedTerminal.flush();
attachedTerminal.submitByClick();
attachedTerminal.setLimited();
attachedTerminal.mutate();
attachedTerminal.flush();
await tick();
assert.ok(attachedTerminal.button && !attachedTerminal.button.disabled,
  'attachments preserve the manual recovery button');
assert.equal(attachedTerminal.sent.length, 0, 'attachment cannot be discarded by automatic navigation');

const unrelatedPanel = mount(true, null, true, '', 'Unknown errorsStart new chat');
unrelatedPanel.flush();
await tick();
assert.equal(unrelatedPanel.button, null,
  'similar but nonmatching errors must not trigger HSTRY recovery');

const strayError = mount(true, null, true, '', 'Unknown error');
strayError.flush();
await tick();
assert.equal(strayError.button, null, 'unrelated errors without a paired new-chat panel are ignored');

const withDraft = mount(true, null, true, 'A message I have not sent');
withDraft.flush();
await tick();
assert.equal(withDraft.sent.length, 0, 'unsent text must not be lost to same-tab navigation');
assert.equal(withDraft.button.disabled, false, 'manual retry remains possible after saving draft');

const alreadyFull = mount(true, null, true);
alreadyFull.flush();
await tick();
assert.equal(alreadyFull.sent.length, 1, 'focused, already-full chat must automatically continue');
assert.equal(alreadyFull.sent[0].automatic, true);
alreadyFull.redrawPanel();
alreadyFull.flush();
await tick();
assert.ok(alreadyFull.button, 'React redraw must restore the takeover button');
assert.equal(alreadyFull.sent.length, 1, 'React redraw must not create a second continuation');

const asleep = mount(true);
asleep.flush();
await tick();
assert.equal(asleep.sent.length, 0, 'inactive expired tab must not auto-open');
asleep.focus();
asleep.flush();
await tick();
assert.equal(asleep.sent.length, 1, 'returning to expired tab triggers one continuation');

const current = mount(false);
current.flush();
current.submitByClick();
current.setLimited();
current.mutate();
current.flush();
await tick();
assert.ok(current.button);
assert.equal(current.sent.length, 1, 'one new warning launches one continuation');
assert.equal(current.sent[0].automatic, true);
current.mutate();
current.flush();
await tick();
assert.equal(current.sent.length, 1, 'mutation storm must not open duplicate chat');

const keyboard = mount(false);
keyboard.flush();
keyboard.submitByEnter();
keyboard.setLimited();
keyboard.mutate();
keyboard.flush();
await tick();
assert.equal(keyboard.sent.length, 1, 'Enter submission triggers automatic handoff');
assert.equal(keyboard.sent[0].automatic, true);

const serverOnly = mount(false, null, true, '', '', false);
serverOnly.flush();
serverOnly.serverError({ path, failedMessage: 'now?', includesAttachments: false });
await tick();
assert.ok(serverOnly.button, 'exact server rejection offers recovery without native error panel');
assert.equal(serverOnly.sent.length, 1, 'server rejection triggers continuation');
assert.equal(serverOnly.sent[0].automatic, true);
assert.equal(serverOnly.sent[0].failedMessage, 'now?', 'rejected user text is carried');
serverOnly.serverError({ path, failedMessage: 'now?', includesAttachments: false });
serverOnly.flush();
await tick();
assert.equal(serverOnly.sent.length, 1, 'repeated server errors cannot duplicate takeover');

const staleResponse = mount(false, null, true, '', '', false);
staleResponse.serverError({ path: '/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
  failedMessage: 'wrong conversation' });
assert.equal(staleResponse.sent.length, 0, 'responses from another tab route are ignored');
assert.equal(staleResponse.button, null);

const failedAttachment = mount(false, null, true, '', '', false);
failedAttachment.serverError({ path, failedMessage: 'look', includesAttachments: true });
await tick();
assert.equal(failedAttachment.sent.length, 0, 'attachment rejection never auto-navigates');
assert.ok(failedAttachment.button, 'manual recovery remains available');
failedAttachment.manualClick();
await tick();
assert.equal(failedAttachment.sent[0].missingAttachments, true);

const failedOversized = mount(false, null, true, '', '', false);
failedOversized.serverError({ path, oversized: true });
failedOversized.manualClick();
await tick();
assert.equal(failedOversized.sent.length, 0, 'overlong rejected text is never discarded silently');

const changedChat = mount(false);
changedChat.flush();
changedChat.submitByClick();
changedChat.setPath('/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
changedChat.setLimited();
changedChat.mutate();
changedChat.flush();
await tick();
assert.equal(changedChat.sent.length, 0, 'activity in another conversation is not a trigger');

const obsolete = mount(true, { version: '0.4.38', isLive: () => false });
obsolete.flush();
assert.ok(obsolete.button, 'stale same-version context must be replaced');
const live = mount(true, { version: '0.4.38', isLive: () => true });
live.flush();
assert.equal(live.button, null, 'healthy same-version handler remains installed');

// An extension context update can reload the original chat after its terminal
// panel disappears. The remembered, exact-path retry must finish the handoff.
const retryAfterReload = mount(false, null, false, '', 'Normal conversation', false,
  '', '', false, { path, at: Date.now(), automatic: true,
    serverLimit: true, failedMessage: 'now?' });
await tick(); // Let the synthetic Chrome response settle before advancing timers.
retryAfterReload.flush();
await tick();
assert.equal(retryAfterReload.sent.length, 1,
  'valid reload receipt continues even without the vanished error panel');
assert.equal(retryAfterReload.sent[0].automatic, true,
  'retry preserves the original automatic action');
assert.equal(retryAfterReload.sent[0].failedMessage, 'now?',
  'retry must retain the rejected user message');
assert.equal(retryAfterReload.assignedUrl,
  'https://chatgpt.com/g/g-p-6818bc97551c8191865a07d09f7b3678-1hood',
  'reload recovery navigates within the source project');

const expiredRetry = mount(false, null, false, '', 'Normal conversation', false,
  '', '', false, { path, at: Date.now() - 90_000, automatic: true });
expiredRetry.flush();
await tick();
assert.equal(expiredRetry.sent.length, 0, 'expired reload receipt cannot launch a handoff');

const wrongPathRetry = mount(false, null, false, '', 'Normal conversation', false,
  '', '', false, { path: '/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    at: Date.now(), automatic: true });
wrongPathRetry.flush();
await tick();
assert.equal(wrongPathRetry.sent.length, 0, 'different-chat receipt cannot launch a handoff');

const orphanPending = mount(false, null, false, '', 'Normal conversation', false,
  '', '', false, null, false,
  { status: 'started', hasDestination: false, recoveryEligible: true });
orphanPending.flush();
await tick();
assert.equal(orphanPending.continuationButton?.disabled, false);
assert.equal(orphanPending.continuationButton?.textContent, 'Recover unconfirmed continuation');
orphanPending.clickContinuation();
await tick();
assert.equal(orphanPending.confirmationCount, 1);
assert.equal(orphanPending.sent.length, 0, 'declining recovery cannot create a chat');
orphanPending.allowRecovery();
orphanPending.clickContinuation();
await tick();
assert.equal(orphanPending.sent.length, 1);
assert.equal(orphanPending.sent[0].recoverOrphan, true,
  'only an explicitly confirmed stale recovery may replace the orphan');

const stalledNavigation = mount(true);
stalledNavigation.flush();
stalledNavigation.manualClick();
await tick();
assert.equal(stalledNavigation.button.disabled, true);
stalledNavigation.flush();
await tick();
assert.equal(stalledNavigation.button.disabled, false,
  'cancelled navigation restores the button without clearing the saved handoff');
assert.equal(stalledNavigation.sent.length, 1, 'navigation watchdog never duplicates START');

const hungStart = mount(true, null, false, '', warning, true, '', '', false, null, true);
hungStart.flush();
hungStart.manualClick();
assert.equal(hungStart.button.disabled, true, 'pending START shows a progress state');
hungStart.flush();
await tick();
assert.equal(hungStart.button.disabled, false,
  'unanswered START must not leave the chat button disabled indefinitely');
assert.equal(hungStart.sent.length, 1, 'timeout must not create a duplicate handoff');
hungStart.releaseStart();
await tick();
assert.equal(hungStart.assignedUrl, 'https://chatgpt.com/g/g-p-6818bc97551c8191865a07d09f7b3678-1hood',
  'late START acknowledgement must still navigate the original source');
assert.equal(hungStart.assignments, 1);
assert.equal(hungStart.sent.length, 1);

const resumeReceipt = { status: 'started', hasDestination: false, resume: {
  tabId: 600, landingUrl: 'https://chatgpt.com/g/g-p-6818bc97551c8191865a07d09f7b3678-1hood',
  sourceUrl: 'https://chatgpt.com' + path,
  intentToken: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', intentCreatedAt: Date.now(),
} };
const lostAck = mount(true, null, false, '', warning, true, '', '', false, null, true, resumeReceipt);
lostAck.flush();
lostAck.manualClick();
lostAck.flush();
await tick();
assert.equal(lostAck.assignments, 1, 'a lost reply recovers its existing durable receipt');
assert.equal(lostAck.sent.length, 1, 'read-only recovery never submits another START');
assert.equal(JSON.parse(lostAck.sourceIntent).token, resumeReceipt.resume.intentToken);
lostAck.releaseStart();
await tick();
assert.equal(lostAck.assignments, 1, 'a later original reply cannot navigate twice');

for (const changed of ['draft', 'attachment', 'path']) {
  const delayed = mount(true, null, false, '', warning, true, '', '', false, null, true, resumeReceipt);
  delayed.flush();
  delayed.manualClick();
  if (changed === 'draft') delayed.setDraft('new unsent text');
  if (changed === 'attachment') delayed.setAttachment(true);
  if (changed === 'path') delayed.setPath('/c/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  delayed.flush();
  delayed.releaseStart();
  await tick();
  assert.equal(delayed.assignments, 0, `delayed acknowledgement must preserve changed ${changed}`);
  assert.equal(delayed.sourceIntent, undefined);
}


// A completed continuation is discoverable when the original chat is reopened
// in a fresh browser window, with no new-chat action until the user clicks.
const linked = mount(false, null, false, '', 'Normal conversation', false,
  '', '', false, null, false, { status: 'completed', hasDestination: true });
await tick();
assert.equal(linked.continuationButton?.textContent, 'Open continuation');
assert.equal(linked.continuationButton.disabled, false);
assert.equal(linked.opens.length, 0, 'revisiting a source never opens a tab automatically');
linked.clickContinuation();
await tick();
assert.equal(linked.opens.length, 1);
assert.equal(linked.opens[0].type, 'HSTRY_TAKEOVER_OPEN');
assert.equal(linked.continuationButton.textContent, 'Continuation opened');

const oldReceipt = mount(false, null, false, '', 'Normal conversation', false,
  '', '', false, null, false, { status: 'completed', hasDestination: false });
await tick();
assert.equal(oldReceipt.continuationButton?.disabled, true);
assert.match(oldReceipt.continuationButton.textContent, /link missing/i);
assert.equal(oldReceipt.opens.length, 0);
const pendingReceipt = mount(false, null, false, '', 'Normal conversation', false,
  '', '', false, null, false, { status: 'started', hasDestination: false });
await tick();
assert.equal(pendingReceipt.continuationButton?.textContent, 'Continuation pending');
assert.equal(pendingReceipt.continuationButton.disabled, true);

console.log('PASS automatic continuation handles already-full focused chats, SPA and DOM redraws without duplicates');
