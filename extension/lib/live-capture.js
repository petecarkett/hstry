// Durable write-ahead capture of visible ChatGPT messages. The canonical
// conversation importer owns HSTRY's indexed messages; this queue holds DOM
// observations until a successful canonical ingestion confirms their content.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJECT = /^g-p-[0-9a-f]{32}$/i;
const MAX_TEXT = 500_000;

export function conversationFromUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { return null; }
  if (url.origin !== 'https://chatgpt.com') return null;
  const match = /^\/(?:g\/(g-p-[0-9a-f]{32})(?:-[^/]*)\/)?c\/([0-9a-f-]{36})(?:\/)?$/i.exec(url.pathname);
  if (!match || !UUID.test(match[2])) return null;
  return { conversationId: match[2].toLowerCase(), projectId: match[1]?.toLowerCase() ?? null,
    url: `${url.origin}${url.pathname}` };
}

export function validLiveCapture(raw, senderUrl) {
  // A message queued just before SPA navigation remains valid after the tab
  // moves to another ChatGPT chat; both URLs must still be same-origin.
  let sender;
  try { sender = new URL(senderUrl); } catch { return null; }
  if (sender.origin !== 'https://chatgpt.com' || !raw || typeof raw !== 'object') return null;
  const route = conversationFromUrl(raw.url ?? senderUrl);
  if (!route) return null;
  if (route.conversationId !== raw.conversationId || route.projectId !== (raw.projectId ?? null)) return null;
  if (!UUID.test(raw.messageId ?? '') || !['user', 'assistant'].includes(raw.role)) return null;
  if (typeof raw.content !== 'string' || !raw.content.trim() || raw.content.length > MAX_TEXT) return null;
  return { ...route, messageId: raw.messageId.toLowerCase(), role: raw.role,
    content: raw.content.trim(), title: String(raw.title ?? '').slice(0, 300),
    observedAt: Date.now() };
}

// Resolve account/project from the existing canonical discovery checkpoint.
export function resolveLiveOwner(capture, status) {
  const state = status.chatgpt?.state ?? {};
  const scopes = state.pending?.scopes ?? state.sourceRoutes ?? [];
  const candidates = scopes.filter(scope =>
    (scope.projectId ?? null) === (capture.projectId ?? null) &&
    typeof scope.sourceId === 'string' && typeof scope.accountId === 'string');
  const owners = new Map(candidates.map(scope => [scope.accountId, scope]));
  if (owners.size !== 1) return null;
  return owners.values().next().value;
}

// A project name is usable when all discovered scopes agree, even if account
// ownership must still be resolved from the canonical archive.
export function resolveLiveProjectName(capture, status) {
  if (!capture.projectId) return null;
  const state = status.chatgpt?.state ?? {};
  const scopes = state.pending?.scopes ?? state.sourceRoutes ?? [];
  const names = new Set(scopes.filter(s => s.projectId === capture.projectId)
    .map(s => s.projectName?.trim()).filter(Boolean));
  return names.size === 1 ? [...names][0] : null;
}

// Generic titles and unspecific predecessor labels do not establish a task.
function vagueTaskTitle(value) {
  if (/^(?:(?:continue|resume|recover)\s+(?:(?:the|existing|current|previous|unfinished|project|chat|this)\s+)*(?:work|tasks?|project|history|conversation)|continue the unfinished work from this existing ChatGPT conversation.*)$/i.test(String(value ?? '').trim())) return true;
  return /^(?:new chat|chatgpt|task status check|read history chat|recover conversation history|continue (?:qa verification|existing project|(?:the )?conversation)|(?:continue|advance|resume)\s+(?:the\s+)?(?:\S+\s+)?work)$/i
    .test(String(value ?? '').trim());
}

// Reuse a specific predecessor task rather than labelling every continuation
// "Continue Existing Work". Follow only explicit same-project HSTRY handoffs.
export function taskFromHstryContinuation(generated, parentUrl, archived, sourceId, projectId) {
  if (!vagueTaskTitle(generated)) return generated;
  let parent = conversationFromUrl(parentUrl);
  if (!parent || parent.projectId !== (projectId ?? null)) return null;
  const seen = new Set();
  for (let i = 0; parent && i < 8; i++) {
    if (parent.projectId !== (projectId ?? null) || seen.has(parent.conversationId)) return null;
    seen.add(parent.conversationId);
    const entry = (archived ?? []).find(item => item?.source_id === sourceId &&
      (item.workspace ?? null) === (projectId ?? null) &&
      item.external_id?.toLowerCase() === parent.conversationId);
    if (!entry) return null;
    const raw = String(entry.title ?? '').trim();
    const formatted = raw.match(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} — ([^—]+) — (.+)$/);
    const name = formatted ? formatted[2] : raw;
    const task = name.replace(/^(?:Branch · |Branch of )/i, '').replace(/\s+\d+$/, '');
    if (task && !vagueTaskTitle(task) && !/^Continue the unfinished work/i.test(task)) {
      // A root chat has no project slug. Preserve a real project label
      // from its verified same-account parent instead of losing it.
      if (!projectId && formatted && formatted[1] !== 'Workspace') {
        return formatted[1] + ' — ' + task;
      }
      return task;
    }
    const prompt = String(entry.first_user_message ?? '');
    if (!/^(?:continue the unfinished work|take over from this chat|resume (?:this|the) (?:chat|conversation))/i.test(prompt.trim())) return null;
    const link = prompt.match(/https:\/\/chatgpt\.com\/(?:g\/[^\s)]+?\/)?c\/[0-9a-f-]{36}/i);
    parent = link ? conversationFromUrl(link[0]) : null;
  }
  return null;
}

// Derive a continuation number from canonical archived conversations, not from
// a second sequence counter. Branches reuse their parent's number.
export function nextArchivedTaskNumber(nativeTitle, archived, sourceId, projectId, currentId,
    openedAtMs = Date.now()) {
  const task = String(nativeTitle || '').trim().replace(/\s+\d+$/, '').toLowerCase();
  if (!task || vagueTaskTitle(task) ||
      /\s+\d+$/.test(String(nativeTitle || '').trim())) return null;
  const limit = openedAtMs / 1000;
  const related = [];
  for (const entry of archived ?? []) {
    const at = typeof entry?.created_at === 'number' ? entry.created_at
      : Date.parse(entry?.created_at ?? '') / 1000;
    if (entry?.source_id !== sourceId || (entry.workspace ?? null) !== (projectId ?? null) ||
        entry.external_id === currentId || /^(?:Branch · |Branch of )/i.test(entry.title ?? '') ||
        entry.message_count === 0 || entry.message_count === 1 ||
        !Number.isFinite(at) || at > limit) continue;
    const raw = String(entry.title ?? '').trim()
      .replace(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2} — ([^—]+) — /,
        (_, label) => !projectId && label !== 'Workspace' ? label + ' — ' : '');
    const match = raw.match(/^(.*?)(?:\s+(\d+))?$/);
    if (match && match[1].toLowerCase() === task) {
      related.push({ at, id: entry.external_id, explicit: match[2] ? Number(match[2]) : null });
      continue;
    }
    // A generic HSTRY handoff is part of the series when its verified
    // predecessor resolves to the same task in this same project/account.
    const link = String(entry.first_user_message ?? '')
      .match(/https:\/\/chatgpt\.com\/(?:g\/[^\s)]+?\/)?c\/[0-9a-f-]{36}/i)?.[0];
    if (taskFromHstryContinuation(entry.title, link, archived, sourceId, projectId)
        ?.toLowerCase() === task) {
      related.push({ at, id: entry.external_id, explicit: null });
    }
  }
  related.sort((a, b) => a.at - b.at || String(a.id).localeCompare(String(b.id)));
  let number = 0;
  for (const entry of related) number = entry.explicit ? Math.max(number, entry.explicit) : number + 1;
  return number ? number + 1 : null;
}

// Root URLs alone do not identify the active account. Only a matching
// account observed on the native first submission permits Workspace naming.
export function resolveWorkspaceTitleOwner(route, status, nativeAccountId = null) {
  if (!route) return null;
  const owner = resolveLiveOwner(route, status);
  if (!owner?.sourceId?.startsWith('chatgpt-web-')) return null;
  if (!route.projectId && (!UUID.test(nativeAccountId ?? '') ||
      owner.accountId.toLowerCase() !== nativeAccountId.toLowerCase())) return null;
  return owner;
}

// Chat opening is captured before a rename, not at rename time. Use the same
// Europe/London timezone for every browser running this workspace workflow.
export function proposedWorkspaceChatTitle(settings, status, route, nativeTitle,
    openedAtMs, seriesNumber = null, nativeAccountId = null) {
  if (settings?.chatgptWorkspaceOnly !== true || settings?.autoNameNewChats !== true ||
      settings?.providers?.chatgpt !== true || !route ||
      !Number.isSafeInteger(openedAtMs) || openedAtMs < Date.UTC(2015, 0, 1) ||
      openedAtMs > Date.now() + 60_000) return null;
  if (!resolveWorkspaceTitleOwner(route, status, nativeAccountId)) return null;
  const project = route.projectId ? resolveLiveProjectName(route, status) : 'Workspace';
  if (!project) return null;
  const title = String(nativeTitle ?? '').trim().replace(/\s+[-|]\s+ChatGPT$/i, '');
  if (!title || vagueTaskTitle(title) ||
      title.length > 90 || title.includes('\n') || /^\d{4}-\d{2}-\d{2} \d{2}:\d{2} — /.test(title)) return null;
  const name = String(project).replace(/\s+/g, ' ').trim().slice(0, 50);
  if (!name || title.toLowerCase().startsWith(name.toLowerCase() + ' — ')) return null;
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(openedAtMs)).filter(part => part.type !== 'literal')
    .map(part => [part.type, part.value]));
  const time = `${values.year}-${values.month}-${values.day} ${values.hour}:${values.minute}`;
  const numbered = Number.isSafeInteger(seriesNumber) && seriesNumber > 0 && seriesNumber < 10_000 &&
    !/\s+\d+$/.test(title) ? `${title} ${seriesNumber}` : title;
  if (!route.projectId && /^[^—]{1,50} — .+/.test(numbered)) return time + ' — ' + numbered;
  return time + ' — ' + name + ' — ' + numbered;
}

// Prioritize verified captured conversations without bypassing canonical account
// ownership, per-conversation dedupe, or ordinary scan fairness.
export function nextContinuationPriority(queue, receipts, state) {
  const pending = state?.pending;
  if (!pending?.scopes || pending.priority || pending.parkedPriority ||
      pending.nativeDetail || pending.retryYieldToScan === true ||
      Number.isFinite(pending.lastPriorityProcessed) &&
        pending.processed - pending.lastPriorityProcessed < 3) return null;
  const done = new Set(pending.priorityDoneIds ?? []);
  const owners = new Map();
  for (const capture of Object.values(queue ?? {})) {
    if (!UUID.test(capture?.conversationId ?? '') || !capture.indexedSource) continue;
    const existing = owners.get(capture.conversationId);
    const candidate = { sourceId: capture.indexedSource,
      projectId: capture.projectId ?? null };
    owners.set(capture.conversationId,
      existing && (existing.sourceId !== candidate.sourceId ||
        existing.projectId !== candidate.projectId) ? { ambiguous: true } :
        existing?.ambiguous ? existing : candidate);
  }
  const taskFor = (id, capture, explicitReceipt = false) => {
    if (done.has(id) || !capture || capture.ambiguous) return null;
    const matching = pending.scopes.filter(scope =>
      !scope.archived && scope.sourceId === capture.sourceId &&
      (scope.projectId ?? null) === capture.projectId);
    if (matching.length !== 1 || typeof matching[0].accountKey !== 'string' ||
        (!explicitReceipt && (!matching[0].accountId ||
          typeof matching[0].accountId !== 'string')) ||
        (state.ignoredFailures ?? []).some(entry =>
          entry.conversationId === id && entry.accountKey === matching[0].accountKey &&
          (entry.projectId ?? null) === capture.projectId) ||
        (state.failureDetails ?? []).some(entry => !entry.resolvedAtMs &&
          entry.conversationId === id && entry.accountKey === matching[0].accountKey &&
          (entry.projectId ?? null) === capture.projectId &&
          (entry.accessVerification?.canRetry === false ||
           entry.manualReviewPending === true))) return null;
    return { conversationId: id, sourceId: capture.sourceId,
      accountKey: matching[0].accountKey, projectId: capture.projectId,
      kind: 'continuation' };
  };
  const ordered = Object.entries(receipts ?? {}).filter(([key, receipt]) =>
    key.startsWith('hstryTakeoverSource:') && receipt?.status === 'completed' &&
    receipt.automatic === true && Number.isFinite(receipt.completedAt))
    .sort((a, b) => b[1].completedAt - a[1].completedAt);
  for (const [key, receipt] of ordered) {
    const id = key.slice('hstryTakeoverSource:'.length);
    const route = conversationFromUrl(receipt.originalUrl);
    const capture = owners.get(id);
    if (!route || route.conversationId !== id ||
        capture?.projectId !== route.projectId) continue;
    const task = taskFor(id, capture, true);
    if (task) return task;
  }
  // An indexed live capture is also a bounded recovery request. Unlike a
  // handoff receipt it has no original URL, so only its verified source/project
  // scope may authorize the existing canonical native-detail path.
  for (const [id, capture] of owners) {
    if (Object.hasOwn(receipts ?? {}, 'hstryTakeoverSource:' + id)) continue;
    const task = taskFor(id, capture);
    if (task) return task;
  }
  return null;
}

// Restore a user-selected unresolved history to the existing paced recovery
// path, without clearing its provenance or unrelated checkpoint state.
export function recheckManualReview(state, identity) {
  if (!UUID.test(identity?.conversationId ?? '')) return null;
  const records = state?.failureDetails ?? [];
  const sameScope = entry => entry.conversationId === identity.conversationId &&
    entry.accountKey === identity.accountKey &&
    entry.sourceId === identity.sourceId &&
    (entry.projectId ?? null) === (identity.projectId ?? null);
  if (records.some(entry => sameScope(entry) && !entry.resolvedAtMs &&
      entry.accessVerification?.canRetry === false)) return null;
  const eligible = entry => sameScope(entry) && entry.manualReviewPending === true &&
    !entry.resolvedAtMs;
  if (!records.some(eligible)) return null;
  const failureDetails = records.map(entry => {
    if (!eligible(entry)) return entry;
    const next = { ...entry };
    delete next.manualReviewPending;
    delete next.nextRetryAtMs;
    return next;
  });
  return { ...state, failureDetails };
}

export function appendLiveCaptures(current, items) {
  let next = current;
  for (const item of items) {
    const key = `${item.conversationId}:${item.messageId}`;
    if (next[key]?.content === item.content && next[key]?.role === item.role) continue;
    if (next === current) next = { ...current };
    next[key] = item;
  }
  return next;
}

export function appendLiveCapture(current, item) {
  return appendLiveCaptures(current, [item]);
}

export function confirmLiveCapture(current, { conversationId, confirmed }) {
  if (!UUID.test(conversationId ?? '') || !confirmed || typeof confirmed !== 'object') return current;
  let next = current;
  for (const [key, entry] of Object.entries(current)) {
    if (entry.conversationId !== conversationId ||
        typeof confirmed[entry.messageId] !== 'string') continue;
    const canonical = confirmed[entry.messageId].replace(/\s+/g, ' ').trim();
    const local = entry.content.replace(/\s+/g, ' ').trim();
    if (canonical !== local) continue;
    if (next === current) next = { ...current };
    delete next[key];
  }
  return next;
}

export function canonicalMessages(detail) {
  const confirmed = {};
  const nodes = Array.isArray(detail?.messages) &&
      detail?.page_info?.has_previous_page === false &&
      detail.page_info.has_next_page === false
    ? detail.messages.map(message => [message.id, { message }])
    : Object.entries(detail?.mapping ?? {});
  for (const [key, node] of nodes) {
    const id = node?.message?.id ?? node?.id ?? key;
    if (!UUID.test(id)) continue;
    const content = node?.message?.content;
    if (content?.content_type !== 'text' && content?.content_type !== 'multimodal_text') continue;
    const parts = content.parts;
    if (!Array.isArray(parts) || !parts.every(part => typeof part === 'string')) continue;
    confirmed[id.toLowerCase()] = parts.join('\n').trim();
  }
  return confirmed;
}
