import assert from 'node:assert/strict';

// Persistent storage survives a same-version extension reload; session storage
// does not. Reinject once per extension load, not once per manifest version.
const session = new Map();
let injections = 0;
const injected = [];
const queries = [];
let blockedTab = 43;
const tabs = [
  { id: 42, active: true, url: 'https://chatgpt.com/c/test' },
  { id: 43, active: false, url: 'https://chatgpt.com/c/other' },
  ...Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, active: false, url: `https://chatgpt.com/c/background-${i}` })),
];
// Accelerate only the bounded production timeout; preserve regular test delays.
const nativeSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) =>
  nativeSetTimeout(fn, ms === 3000 ? 10 : ms, ...args);
const on = { addListener() {} };
let activateTab;
globalThis.chrome = {
  runtime: { getManifest: () => ({ version: '0.4.23' }), onMessage: on, onInstalled: on },
  tabs: {
    onUpdated: on, onActivated: { addListener(fn) { activateTab = fn; } }, onRemoved: on,
    get: async id => tabs.find(tab => tab.id === id),
    query: async filters => {
      queries.push(filters);
      return filters.active ? tabs.filter(tab => tab.active) : tabs;
    },
  },
  scripting: { executeScript: options => {
    injections++; injected.push(options);
    if (options.target.tabId === blockedTab) return new Promise(() => {});
    return Promise.resolve();
  } },
  storage: {
    local: { get: async () => ({ hstryTakeoverContentVersion: '0.4.23' }) },
    session: {
      get: async key => ({ [key]: session.get(key) }),
      set: async values => { for (const [key, value] of Object.entries(values)) session.set(key, value); },
    },
  },
};

async function boot(n) {
  await import(new URL('../handoff-background.js?worker=' + n, import.meta.url));
  // Let the asynchronous storage read, tab query, injection and write settle.
  await new Promise(resolve => setTimeout(resolve, 30));
}

await boot(1);
assert.equal(injections, 3, 'worker startup must not inject hundreds of inactive chat tabs');
assert.equal(injected[0].world, 'MAIN', 'network observer uses page-world fetch');
assert.deepEqual(injected.slice(0, 3).map(x => x.files[0]),
  ['handoff-network.js', 'handoff-content.js', 'live-content.js']);
assert.equal(queries.at(-1).active, true, 'startup must inspect only active tabs');
assert.deepEqual(injected.slice(0, 3).map(x => x.target.tabId), [42, 42, 42]);

blockedTab = null;
activateTab({ tabId: 43 });
await new Promise(resolve => setTimeout(resolve, 15));
assert.equal(injections, 5, 'existing inactive chat receives its observers on activation');
assert.deepEqual(injected.slice(3, 5).map(x => x.target.tabId), [43, 43]);
await boot(2);
assert.equal(injections, 8, 'next worker starts with only active tab');

await boot(3);
assert.equal(injections, 11, 'worker restart repairs only the active tab');
assert.equal(queries.at(-1).active, true, 'completed sweep skips inactive tabs');
assert.deepEqual(injected.slice(-3).map(x => x.target.tabId), [42, 42, 42]);

session.clear(); // Chrome clears session storage on extension reload.
await boot(4);
assert.equal(injections, 14, 'same-version reload repairs active tab only');
globalThis.setTimeout = nativeSetTimeout;
console.log('PASS bounded startup; inactive tab recovers on activation without bulk injection');
