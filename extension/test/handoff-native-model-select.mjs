import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Regression: a pre-hydrated picker may already say Extra High, but the
// destination still needs a fresh native model choice before the first Send.
const source = readFileSync(new URL('../handoff-content.js', import.meta.url), 'utf8');
const begin = source.indexOf('  async function ensureHandoffModel(intent, editor) {');
const end = source.indexOf('\n  function enterPrompt(', begin);
assert(begin > 0 && end > begin, 'test the real model-selection function');
const isolatedFunction = source.slice(begin, end);

function environment(initialModel = '6 Extra High', hasPicker = true) {
  let label = initialModel, expanded = false, sliderValue = 1;
  let menuOpens = 0, gptSixClicks = 0, sliderMoves = 0;
  const show = () => [{ width: 1 }];
  const picker = {
    innerText: label, disabled: false, getClientRects: show,
    closest: () => null,
    getAttribute: name => name === 'aria-expanded' ? String(expanded) : null,
    click() { expanded = !expanded; if (expanded) menuOpens++; },
  };
  const six = {
    innerText: 'GPT-6', disabled: false, getClientRects: show, closest: () => null,
    getAttribute: () => null,
    click() { gptSixClicks++; label = '6 Medium'; picker.innerText = label; sliderValue = 1; },
  };
  const slider = { getAttribute(name) {
    if (name === 'aria-valuenow') return String(sliderValue);
    if (name === 'aria-valuemax') return '4';
    return null;
  } };
  const power = {
    getClientRects: show, closest: () => null, querySelector: () => slider,
    getAttribute: name => name === 'aria-describedby' ? 'power-label' : null,
    dispatchEvent(event) {
      if (event.key === 'ArrowRight') sliderValue++;
      if (event.key === 'ArrowLeft') sliderValue--;
      sliderMoves++;
      label = sliderValue === 3 ? '6 Extra High' : '6 Medium';
      picker.innerText = label;
    },
  };
  const menu = {
    getClientRects: show, closest: () => null, getAttribute: () => null,
    dispatchEvent(event) { if (event.key === 'Escape') expanded = false; },
  };
  const editor = {};
  const intent = { token: 'single-origin-token', sourceUrl: 'https://chatgpt.com/c/11111111-1111-4111-8111-111111111111',
    landingUrl: 'https://chatgpt.com/', modelLabel: '6 Extra High' };
  const doc = {
    querySelectorAll(selector) {
      if (selector === 'button[aria-label="Select ChatGPT model"]') return hasPicker ? [picker] : [];
      if (selector === '[role="menuitemradio"]') return expanded ? [six] : [];
      if (selector === '[aria-label="Power"][data-reasoning-slider]') return expanded ? [power] : [];
      if (selector === '[role="menu"]') return expanded ? [menu] : [];
      return [];
    },
    getElementById: name => name === 'power-label'
      ? { textContent: sliderValue === 3 ? 'Extra High, 4 of 5.' : 'Medium, 2 of 5.' }
      : null,
  };
  const context = { document: doc, URL, intent, editor,
    comparableText: value => String(value ?? '').replace(/\s+/g, ' ').trim(),
    REQUIRED_HANDOFF_MODEL: '6 Extra High',
    matchesSourceModel: target => picker.innerText === target,
    readSourceIntent: () => intent,
    onHandoffLanding: () => true,
    editableElement: () => editor,
    composerText: () => '', hasUnsentAttachments: () => false,
    pause: async () => {}, getComputedStyle: () => ({ visibility: 'visible' }),
    KeyboardEvent: class { constructor(type, options) { this.key = options.key; } },
  };
  vm.runInNewContext(isolatedFunction + '\nthis.select = ensureHandoffModel;', context);
  return { context, intent, editor, stats: () => ({ menuOpens, gptSixClicks, sliderMoves, expanded, label }) };
}

const alreadyMatching = environment();
await alreadyMatching.context.select(alreadyMatching.intent, alreadyMatching.editor);
assert.equal(alreadyMatching.stats().gptSixClicks, 1,
  'must explicitly select GPT-6 via native menu even when initial label says Extra High');
assert.equal(alreadyMatching.stats().label, '6 Extra High');
assert.equal(alreadyMatching.stats().expanded, false);

const medium = environment('6 Medium');
await medium.context.select(medium.intent, medium.editor);
assert.equal(medium.stats().gptSixClicks, 1, 'must correct Medium via native menu');
assert.equal(medium.stats().label, '6 Extra High');
assert.equal(medium.stats().expanded, false);

const missing = environment('6 Medium', false);
await assert.rejects(() => missing.context.select(missing.intent, missing.editor),
  /Required ChatGPT model control is unavailable/);
assert.equal(missing.stats().gptSixClicks, 0, 'unknown UI fails closed');

console.log('PASS native GPT-6 Extra High re-selection precedes handoff even when label already matches');
