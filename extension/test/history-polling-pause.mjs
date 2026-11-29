import assert from 'node:assert/strict';

const initial = { pageIndex: 8, scopes: [{ accountId: 'workspace' }] };
const store = {
  hstryHistoryPollingPaused: true,
  settings: {
    port: 41770, token: 'fixture-not-live', intervalMinutes: 15,
    chatgptWorkspaceOnly: true, providers: { chatgpt: true },
  },
  status: {
    chatgpt: {
      running: false, continuationPending: true, progress: { phase: 'queued' },
      state: { pending: structuredClone(initial) }, lastRunMs: Date.now() - 60000,
    },
  },
};
const alarms = new Map([
  ['hstry-sync', { name: 'hstry-sync', periodInMinutes: 15 }],
  ['hstry-sync-continue-chatgpt', { name: 'hstry-sync-continue-chatgpt' }],
  ['hstry-live-index', { name: 'hstry-live-index', periodInMinutes: 5 }],
]);
const listeners = {};
const fakeEvent = name => ({ addListener(fn) { listeners[name] = fn; } });
const originalFetch = globalThis.fetch;
let remoteFetches = 0;
globalThis.fetch = async () => { remoteFetches++; throw Error('Historical fetch must be paused'); };
globalThis.chrome = {
  storage: {
    local: {
      async get(key) {
        if (typeof key === 'string') return { [key]: structuredClone(store[key]) };
        if (Array.isArray(key)) return Object.fromEntries(key.map(k => [k, structuredClone(store[k])]));
        return structuredClone(store);
      },
      async set(v) { Object.assign(store, structuredClone(v)); },
      async getKeys() { return Object.keys(store); },
    },
  },
  alarms: {
    onAlarm: fakeEvent('alarm'),
    async get(name) { return alarms.get(name) ?? null; },
    async getAll() { return [...alarms.values()]; },
    async create(name, options = {}) { alarms.set(name, { name, ...options }); },
    async clear(name) { return alarms.delete(name); },
  },
  runtime: {
    onInstalled: fakeEvent('install'), onStartup: fakeEvent('startup'),
    onMessage: fakeEvent('message'),
  },
  tabs: { onUpdated: fakeEvent('tabupdate'), onRemoved: fakeEvent('tabremove'),
    onActivated: fakeEvent('tabactive') },
  action: {
    onClicked: fakeEvent('clicked'), async setBadgeText() {},
    async setBadgeBackgroundColor() {},
  },
  scripting: {},
};
try {
  await import('../background.js');
  for(let i=0; i<25 && !listeners.startup; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(typeof listeners.startup, 'function');
  listeners.startup();
  for(let i=0; i<30 && alarms.has('hstry-sync'); i++) await new Promise(r => setTimeout(r, 10));
  assert(!alarms.has('hstry-sync'), 'periodic historical scan must be cleared');
  assert(!alarms.has('hstry-sync-continue-chatgpt'), 'pending historical retry must be cleared');
  assert(alarms.has('hstry-live-index'), 'live indexing alarm must remain');
  listeners.alarm({ name: 'hstry-sync' });
  listeners.alarm({ name: 'hstry-sync-continue-chatgpt' });
  await new Promise(r => setTimeout(r, 80));
  assert.equal(remoteFetches, 0, 'stale historical alarms must never fetch');
  assert.equal(store.settings.providers.chatgpt, true, 'live provider stays enabled');
  assert.equal(store.status.chatgpt.continuationPending, true, 'checkpoint stays pending');
  assert.deepEqual(store.status.chatgpt.state.pending, initial, 'checkpoint contents unchanged');
  console.log('PASS: automatic historical scans paused; live alarm and checkpoints retained');
} finally { globalThis.fetch = originalFetch; }
