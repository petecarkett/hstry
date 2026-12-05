import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { takeoverPrompt } from '../handoff-core.js';
const source = 'https://chatgpt.com/c/11111111-1111-4111-8111-111111111111';
const destination = '/c/22222222-2222-4222-8222-222222222222';
const prompt = takeoverPrompt(source);
const script = readFileSync(new URL('../handoff-content.js', import.meta.url), 'utf8');
async function run(path, text, accepted) {
  let intent = { token: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff', sourceUrl: source,
    landingUrl: 'https://chatgpt.com/', at: Date.now() - 31 * 60_000 };
  let observer, wake;
  const messages = [], timers = new Map();
  const bubble = { innerText: text + '\n…\nShow more',
    querySelector: selector => selector === '.whitespace-pre-wrap' ? { innerText: text } : null };
  const context = {
    URL, location: { pathname: path },
    document: {
      body: { textContent: '', append() {} }, getElementById: () => null,
      querySelector: selector => selector.includes('data-user-message-bubble') && text ? bubble : null,
      querySelectorAll: () => [], addEventListener() {},
      createElement: () => ({ setAttribute() {}, style: {} }),
      execCommand: () => assert.fail('Receipt recovery must never type or submit'),
    },
    sessionStorage: {
      getItem: key => key === 'hstry.takeover.sourceIntent' ? JSON.stringify(intent) : null,
      removeItem: key => { if (key === 'hstry.takeover.sourceIntent') intent = null; },
    },
    HTMLTextAreaElement: class {}, addEventListener() {},
    setTimeout: callback => { const id = timers.size + 1; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id), setInterval: () => 1, clearInterval() {},
    MutationObserver: class { constructor(callback) { observer = callback; } observe() {} disconnect() {} },
    chrome: { runtime: { id: 'test-hstry', getManifest: () => ({ version: 'test' }),
      onMessage: { addListener: callback => { wake = callback; } },
      sendMessage: (message, callback) => {
        if (message.type === 'HSTRY_TAKEOVER_STATUS') return queueMicrotask(() => callback({ ok: true, found: false }));
        messages.push(message);
        assert.equal(message.type, 'HSTRY_TAKEOVER_DONE', 'Expired intent must never fetch a prompt for sending');
        assert.equal(message.observedPrompt, text.replace(/\s+/g, ' ').trim());
        queueMicrotask(() => callback(accepted ? { ok: true, completed: true } : { ok: false, error: 'Mismatch' }));
      } } },
  };
  context.window = context; context.top = context;
  vm.runInNewContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  wake({ type: 'HSTRY_TAKEOVER_WAKE' }); observer();
  await new Promise(resolve => setImmediate(resolve));
  return { messages, intent };
}
const recovered = await run(destination, prompt, true);
assert.equal(recovered.messages.length, 1, 'Existing submitted handoff needs one receipt-only reconciliation');
assert.equal(recovered.intent, null, 'Only acknowledged completion retires the exact page intent');
for (const path of ['/', new URL(source).pathname]) {
  const untouched = await run(path, prompt, true);
  assert.deepEqual(untouched.messages, [], 'Expired source or blank landing must never resume submission');
  assert(untouched.intent);
}
const missing = await run(destination, '', false);
assert.deepEqual(missing.messages, []); assert(missing.intent);
const mismatch = await run(destination, 'A different submitted user message', false);
assert(mismatch.intent, 'Rejected receipt keeps its evidence and never submits again');
assert(mismatch.messages.every(message => message.type === 'HSTRY_TAKEOVER_DONE'));
console.log('PASS expired continuation receipt recovery preserves drafts and exactly-once submission');
