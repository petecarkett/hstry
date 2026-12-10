import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { takeoverPrompt } from '../handoff-core.js';

async function run(mode) {

// A destination tab may receive the HSTRY wake before ChatGPT mounts the editor.
// Later DOM insertion must resume the same handoff, without a new chat or duplicate send.
let ready = false;
let observerCallback;
let pollTick;
let pollCancelled = false;
let nextTimerId = 1;
const timers = new Map();
const sent = [];
let composerSends = 0;
let finished = false;
let doneAttempts = 0;
let bannerCount = 0;
const bannerMessages = [];
let activeBanner = null;
let editorValue = '';
let sendReady = true;
let modelReady = true;
let firstUserText = '';
let restoreStaleDraftAfterInsert = false;
let releaseFirstPoll;
const sourceUrl = 'https://chatgpt.com/c/11111111-1111-4111-8111-111111111111';
const prompt = takeoverPrompt(sourceUrl);
const wrongPrompt = takeoverPrompt('https://chatgpt.com/c/22222222-2222-4222-8222-222222222222');
const intentToken = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
let sourceIntent = null;

// ChatGPT uses a ProseMirror div[contenteditable][data-composer-markdown].
const editor = {
  get textContent() { return editorValue; },
  set textContent(value) { editorValue = value; },
  focus() {},
  getBoundingClientRect: () => ({ width: 360, height: 48 }),
  hasAttribute: () => false,
};
const sendButton = {
  disabled: false,
  getBoundingClientRect: () => ({ width: 42, height: 42 }),
  click: () => {
    assert.ok(Number.isFinite(sourceIntent?.sendAttemptedAt), 'send attempt persisted before click');
    composerSends++;
    firstUserText = mode === 'wrong-submitted' ? wrongPrompt : mode === 'missing-submitted' ? '' : editorValue;
    editorValue = '';
    context.location.pathname = '/c/99999999-aaaa-4bbb-8ccc-dddddddddddd';
  },
};
const context = {
  document: {
    body: { textContent: '', append(element) { if (element.id === 'hstry-takeover-feedback') activeBanner = element; } },
    getElementById: id => id === 'hstry-takeover-feedback' ? activeBanner : null,
    querySelector: selector => selector === 'button[aria-label="Select ChatGPT model"]'
      ? { disabled: !modelReady, innerText: modelReady ? '6 Extra High' : 'GPT-6.2' }
      : selector.includes('data-user-message-bubble') && firstUserText
        ? { innerText: firstUserText } : null,
    querySelectorAll: selector => {
      if (selector.startsWith('#prompt-textarea') && selector.includes('[contenteditable="true"][data-composer-markdown]')) return ready ? [editor] : [];
      if (selector.startsWith('button[data-testid="send-button"]')) {
        return editorValue && sendReady ? [sendButton] : [];
      }
      return [];
    },
    createElement: tag => {
      if (tag === 'div') bannerCount++;
      return { dataset: {}, setAttribute() {}, style: {}, textContent: '',
        querySelector() { return null; },
        addEventListener() {},
        replaceChildren(...nodes) {
          this.textContent = nodes.map(node => node.textContent).join('');
          bannerMessages.push(this.textContent);
        },
        remove() { if (activeBanner === this) activeBanner = null; },
      };
    },
    addEventListener() {},
    createRange: () => ({ selectNodeContents() {} }),
    execCommand: (cmd, _ui, text) => {
      assert.equal(cmd, 'insertText');
      editorValue = text;
      if (restoreStaleDraftAfterInsert) {
        restoreStaleDraftAfterInsert = false;
        queueMicrotask(() => { editorValue = 'Restored draft from another chat'; });
      }
      return true;
    },
  },
  location: { pathname: '/' },
  URL,
  addEventListener() {},
  sessionStorage: {
    getItem: key => key === 'hstry.takeover.sourceIntent' && sourceIntent
      ? JSON.stringify(sourceIntent) : null,
    setItem(key, value) { if (key === 'hstry.takeover.sourceIntent') sourceIntent = JSON.parse(value); },
    removeItem(key) { if (key === 'hstry.takeover.sourceIntent') sourceIntent = null; },
  },
  HTMLTextAreaElement: class TextArea {},
  getSelection: () => ({ removeAllRanges() {}, addRange() {} }),
  Event: class { constructor(type) { this.type = type; } },
  setTimeout: callback => {
    const id = nextTimerId++;
    timers.set(id, callback);
    return id;
  },
  clearTimeout: id => timers.delete(id),
  setInterval: callback => { pollTick = callback; return 99; },
  clearInterval: id => { if (id === 99) pollCancelled = true; },
  MutationObserver: class {
    constructor(cb) { observerCallback ||= cb; }
    observe() {}
    disconnect() {}
  },
  chrome: {
    runtime: {
      id: 'test-extension',
      getManifest: () => ({ version: '0.4.25' }),
      onMessage: { addListener() {} },
      lastError: null,
      sendMessage: (message, callback) => {
        if (message.type === 'HSTRY_TAKEOVER_STATUS') {
          queueMicrotask(() => callback({ ok: true, found: false }));
          return;
        }
        sent.push(message.type);
        if (message.type === 'HSTRY_TAKEOVER_POLL' ||
            message.type === 'HSTRY_TAKEOVER_DONE') {
          assert.equal(message.sourceUrl, sourceUrl);
          assert.equal(message.intentToken, intentToken);
          if (message.type === 'HSTRY_TAKEOVER_DONE') {
            assert.equal(message.observedPrompt, prompt.replace(/\s+/g, ' ').trim());
          }
        }
        const response = () => callback(message.type === 'HSTRY_TAKEOVER_POLL'
          ? { ok: true, found: true, prompt,
              original: sourceUrl, intentToken, landingPath: '/' }
          : doneAttempts === 1 ? { ok: true, pending: true } : { ok: true, completed: true });
        // A congested Chrome worker can hold the FIRST storage response for
        // minutes; this must not exhaust the landing retry window.
        if (message.type === 'HSTRY_TAKEOVER_POLL' && !releaseFirstPoll) {
          releaseFirstPoll = response;
        } else {
          queueMicrotask(response);
        }
        if (message.type === 'HSTRY_TAKEOVER_DONE') { doneAttempts++; finished = doneAttempts === 2; }
      },
    },
  },
};
context.window = context;
context.window.top = context;
const script = readFileSync(new URL('../handoff-content.js', import.meta.url), 'utf8');
vm.runInNewContext(script, context, { filename: 'handoff-content.js' });
const settle = async () => { await new Promise(resolve => setImmediate(resolve)); };
const flushTimers = () => {
  const batch = [...timers.values()];
  timers.clear();
  batch.forEach(cb => cb());
};

await settle();
assert.deepEqual(sent, [], 'unrelated new chat must not poll or consume another source');
sourceIntent = { token: intentToken, sourceUrl, landingUrl: 'https://chatgpt.com/',
  at: Date.now(), modelLabel: '6 Extra High' };
if (mode === 'missing-source-model') delete sourceIntent.modelLabel;
if (mode === 'delayed-native-send') sourceIntent.modelLabel = '6 Extra High';
if (mode === 'prior-attempt') {
  ready = true;
  sourceIntent.sendAttemptedAt = Date.now() - 1000;
  pollTick();
  await settle();
  releaseFirstPoll();
  await settle();
  for (let i = 0; i < 8; i++) { observerCallback(); flushTimers(); await settle(); }
  assert.equal(composerSends, 0, 'unknown previous click must never be replayed');
  assert.equal(editorValue, '', 'no new draft inserted after attempted submission');
  assert.equal(doneAttempts, 0, 'completion cannot be invented without a first user turn');
  assert.ok(bannerMessages.some(text => /do not resend automatically/i.test(text)),
    'an attempted send must receive explicit fail-closed feedback');
  return;
}
pollTick();
await settle();
assert.deepEqual(sent, ['HSTRY_TAKEOVER_POLL']);
assert.equal(composerSends, 0, 'must not send before composer exists');
assert.equal(finished, false, 'pending handoff must not be acknowledged prematurely');
assert.equal(bannerCount, 0, 'missing editor is recoverable, not a terminal error');

// Even if the first storage response is delayed for four minutes, the
// in-flight poll is still pending and must not exhaust the 24-second limit.
assert.equal(typeof releaseFirstPoll, 'function');
for (let n = 0; n < 300; n++) {
  observerCallback(); // Frequent React changes starve the DOM debounce.
  pollTick();
}
assert.equal(pollCancelled, false, 'in-flight HSTRY response must keep its landing timer alive');
assert.equal(composerSends, 0);
assert.deepEqual(sent, ['HSTRY_TAKEOVER_POLL'], 'do not dispatch duplicate storage polls');
releaseFirstPoll();
await settle();
pollTick();
assert.equal(pollCancelled, false, 'composer readiness must outlive 4 minutes of DOM changes');
flushTimers(); // No composer yet.
assert.equal(sent.length, 1);
ready = true;
context.location.pathname = '/g/g-p-6a81a59c80e48191a14c2f7c5ccdd387-krar-vst';
observerCallback();
await settle();
assert.equal(composerSends, 0,
  'a delayed source-A handoff must not write or send in project B');
assert.equal(finished, false, 'cross-project page must not receive a completion receipt');
context.location.pathname = '/';
editorValue = 'Unrelated draft from a different chat';
observerCallback(); // A cached destination draft must never be overwritten or sent.
await settle();
assert.equal(composerSends, 0, 'an unrelated destination draft must block automatic sending');
assert.equal(editorValue, 'Unrelated draft from a different chat', 'preserve the existing draft');
assert.equal(finished, false, 'do not acknowledge a blocked handoff');
editorValue = ''; // The user has safely cleared the unrelated draft.
restoreStaleDraftAfterInsert = true;
observerCallback();
await settle();
flushTimers(); // A delayed React draft restore races the native send control.
await settle();
assert.equal(composerSends, 0, 'restored stale draft must never be sent');
assert.equal(editorValue, 'Restored draft from another chat');
assert.equal(finished, false, 'do not acknowledge a stale editor submission');
editorValue = '';
if (mode === 'delayed-native-send') sendReady = false;
observerCallback();
await settle();
flushTimers();
await settle();
if (mode === 'missing-source-model') {
  for (let i = 0; i < 8; i++) { flushTimers(); await settle(); }
  assert.equal(composerSends, 0, 'legacy intent without model proof must not send');
  assert.ok(editorValue, 'unverified-model draft stays preserved');
  assert.equal(doneAttempts, 0, 'missing model cannot complete a receipt');
  return;
}
if (mode === 'delayed-native-send') {
  for (let i = 0; i < 25; i++) { flushTimers(); await settle(); }
  assert.equal(composerSends, 0, 'disabled Send must never be clicked');
  assert.ok(editorValue, 'prepared continuation stays in composer');
  sendReady = true;
  modelReady = false;
  observerCallback();
  for (let i = 0; i < 7; i++) { flushTimers(); await settle(); }
  assert.equal(composerSends, 0, 'wrong model blocks Send even when native button is enabled');
  modelReady = true;
  observerCallback();
  for (let i = 0; i < 5; i++) { flushTimers(); await settle(); }
}
assert.equal(editorValue, '', 'native submit clears the input');
assert.equal(composerSends, 1);
if (!['correct', 'delayed-native-send'].includes(mode)) {
  for (let i = 0; i < 45; i++) { flushTimers(); await settle(); }
  assert.equal(doneAttempts, 0, 'wrong or missing first user message must not receive DONE: ' + mode);
  assert.equal(finished, false);
  assert.equal(composerSends, 1, 'uncertain native submission must not be replayed');
  assert.ok(bannerMessages.some(text => /do not (?:resend|send)/i.test(text)));
  return;
}
if (mode === 'delayed-native-send') {
  for (let i = 0; i < 4; i++) { flushTimers(); await settle(); }
  assert.equal(composerSends, 1, 'readiness recovery sends exactly once');
  assert.equal(doneAttempts, 2, 'completion still needs the native receipt');
  assert.equal(finished, true, 'correct native first message finalises receipt');
  observerCallback();
  flushTimers();
  await settle();
  assert.equal(composerSends, 1, 'later DOM changes never resend');
  return;
}
assert.equal(finished, false, 'a pending receipt must not be marked complete');
flushTimers();
await settle();
assert.equal(finished, true);
assert.equal(composerSends, 1, 'receipt retry never resends the native prompt');
assert.deepEqual(sent, ['HSTRY_TAKEOVER_POLL', 'HSTRY_TAKEOVER_POLL',
  'HSTRY_TAKEOVER_POLL', 'HSTRY_TAKEOVER_POLL',
  'HSTRY_TAKEOVER_DONE', 'HSTRY_TAKEOVER_DONE'],
  'wrong-project navigation must not consume a poll or lose the pending handoff');
assert.equal(bannerCount, 1, 'unsafe feedback reuses one dismissible notice');
assert.equal(bannerMessages.length, 1, 'repeated unsafe feedback is deduplicated without submitting');
assert(bannerMessages.every(text => text.includes('Do not send') && !text.includes('press Send')),
  'an unsafe draft must not invite the user to manually send the wrong source');

observerCallback();
flushTimers();
await settle();
assert.equal(composerSends, 1, 'subsequent mutations must not submit twice');
console.log('PASS late composer recovers the original pending handoff exactly once');

}
for (const mode of ['prior-attempt', 'missing-source-model', 'wrong-submitted', 'missing-submitted', 'correct', 'delayed-native-send']) await run(mode);
