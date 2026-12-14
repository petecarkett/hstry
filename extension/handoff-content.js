// Browser-only continuation UI. It never calls ChatGPT history endpoints.
(() => {
  if (window !== window.top || typeof chrome === 'undefined' || !chrome.runtime?.id) return;
  // A page can outlive an extension reload. Old booleans must not block
  // the new version from replacing an orphaned click handler.
  const version = chrome.runtime.getManifest().version;
  const previous = window.__hstryOneclickInstalled;
  try {
    if (previous?.version === version && previous.isLive?.()) return;
  } catch { /* An earlier extension context may already be invalidated. */ }
  window.__hstryOneclickInstalled = { version, isLive: () => {
    try { return !!chrome.runtime?.id && chrome.runtime.getManifest().version === version; }
    catch { return false; }
  } };
  // A prior extension instance can leave an orphaned DOM button behind.
  // Replace it so its invalidated click handler can no longer be invoked.
  document.getElementById('hstry-continue-chat')?.remove();
  document.getElementById('hstry-open-continuation')?.remove();

  const REQUIRED_HANDOFF_MODEL = '6 Extra High';
  const RETRY_KEY = 'hstry.takeover.retryAfterReload';
  const INTENT_KEY = 'hstry.takeover.sourceIntent';
  // A source action, not merely arriving at a new-chat landing, authorizes
  // consuming the pending prompt. This survives same-tab navigation only.
  function readSourceIntent(receiptOnly = false) {
    try {
      const record = JSON.parse(sessionStorage.getItem(INTENT_KEY) || 'null');
      if (typeof record?.token !== 'string' ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(record.token) ||
          typeof record.sourceUrl !== 'string' ||
          typeof record.landingUrl !== 'string' ||
          !Number.isFinite(record.at) ||
          Date.now() < record.at || (!receiptOnly && Date.now() - record.at >= 30 * 60_000)) return null;
      const source = new URL(record.sourceUrl);
      const landing = new URL(record.landingUrl);
      if (source.origin !== 'https://chatgpt.com' ||
          landing.origin !== source.origin ||
          !/^\/c\/[0-9a-f-]{36}$/i.test(source.pathname) &&
          !/^\/g\/g-p-[^/]+\/c\/[0-9a-f-]{36}$/i.test(source.pathname)) return null;
      return record;
    } catch { return null; }
  }
  const RETRY_TTL_MS = 60_000;
  let retryOnce = false;
  let resumePending = false;
  let reloadRecord = null;
  try {
    const saved = sessionStorage.getItem(RETRY_KEY);
    sessionStorage.removeItem(RETRY_KEY);
    if (saved) {
      const retry = JSON.parse(saved);
      if (retry?.path === location.pathname &&
          Number.isFinite(retry.at) && Date.now() - retry.at < RETRY_TTL_MS &&
          Date.now() >= retry.at) {
        reloadRecord = retry;
        resumePending = true;
        retryOnce = true;
      }
    }
  } catch { /* Session storage is optional; normal clicks still work. */ }

  const WARNING = /you(?:'|\u2019)ve\s+reached\s+the\s+maximum\s+length\s+for\s+this\s+conversation/i;
  let serverLimitPath = reloadRecord?.serverLimit ? location.pathname : null;
  let rejectedMessage = typeof reloadRecord?.failedMessage === 'string' &&
    reloadRecord.failedMessage.length <= 8000 ? reloadRecord.failedMessage : '';
  let rejectedHasAttachments = reloadRecord?.missingAttachments === true;
  let rejectedTooLong = reloadRecord?.oversized === true;
  let resumeWhenComposerReady = false;
  let submittedPath = null;
  let autoAttemptedPath = null;
  let startAttempt = 0;
  let detectionTimer;
  let handoffStarted = false;
  let checkingHandoff = false;
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

  // Title a new chat only after a real user sends from its empty landing page.
  // Existing chats, manually named chats and uncertain account identities stay unchanged.
  const isLanding = path => path === '/' ||
    /^\/g\/g-p-[0-9a-f]{32}(?:-[^/]*)?(?:\/project)?\/?$/i.test(path);
  let newChatLanding = isLanding(location.pathname);
  let landingPath = location.pathname;
  let newChatSubmitted = false, autoTitleAttempted = false, manualTitleEdit = false;
  let firstSubmittedAtMs = null, firstSubmittedPath = null, titleAccount = null, titlePredecessorUrl = null;
  let firstSubmittedText = null, titleHandoffDestination = null;
  let titleProposalInFlight = false, lastProposedTitle = null;
  let titleLookupRetries = 0, titleRetryTimer = null;
  let titleTargetPath = null, lastObservedTitle = '', titleStableSinceMs = 0, titleWaitTimer = null;
  document.addEventListener('click', event => {
    if (!event.isTrusted) return;
    const action = event.target?.closest?.('button, a, [role="button"], [role="menuitem"]');
    const name = (action?.getAttribute?.('aria-label') || action?.textContent || '').trim();
    if (/^new chat$/i.test(name)) {
      // A deliberate New Chat action is not consent to reuse a pending
      // continuation from an earlier conversation in this browser tab.
      sessionStorage.removeItem(INTENT_KEY);
      newChatLanding = true; landingPath = location.pathname;
      newChatSubmitted = false; autoTitleAttempted = false;
      firstSubmittedAtMs = null; firstSubmittedPath = null; titleAccount = null; titlePredecessorUrl = null;
      firstSubmittedText = null; titleHandoffDestination = null;
      clearTimeout(titleRetryTimer); titleLookupRetries = 0;
      lastProposedTitle = null; manualTitleEdit = false; titleTargetPath = null;
      lastObservedTitle = ''; titleStableSinceMs = 0; clearTimeout(titleWaitTimer);
    }
    if (action?.getAttribute?.('role') === 'menuitem' &&
        (/^rename$/i.test(name) || (/^renamer$/i.test(name) && action.getAttribute('aria-keyshortcuts') === 'R'))) {
      manualTitleEdit = true;
    }
  }, true);

  async function renameUsingChatGPT(oldTitle, newTitle, path) {
    const stillSame = () => location.pathname === path && document.title === oldTitle &&
      !manualTitleEdit && !(editableElement()?.textContent || editableElement()?.value || '').trim();
    const waitFor = async read => {
      for (let i = 0; i <= 20 && stillSame(); i++) {
        const found = read();
        if (found) return found;
        if (i < 20) await pause(100);
      }
      return null;
    };
    if (!stillSame() ||
        document.querySelector('[role="menu"], input[name="title-editor"], input[data-inline-rename-input="true"]')) return false;
    const header = [...document.querySelectorAll('main button[aria-haspopup="menu"]')]
      .find(button => button.textContent?.trim() === oldTitle) ??
      document.querySelector('main button[aria-label="Chat actions"][aria-haspopup="menu"]');
    if (!header) return false;
    // ChatGPT's Radix title menu listens to pointerdown, not element.click().
    header.dispatchEvent(new PointerEvent('pointerdown', {
      bubbles: true, pointerId: 1, pointerType: 'mouse',
      button: 0, buttons: 1, isPrimary: true,
    }));
    const rename = await waitFor(() => [...document.querySelectorAll('[role="menuitem"]')]
      .find(item => {
        const label = item.textContent?.trim().toLowerCase();
        return label === 'rename' ||
          (label === 'renamer' && item.getAttribute('aria-keyshortcuts') === 'R');
      }));
    if (!rename || !stillSame()) return false;
    rename.click();
    const editor = await waitFor(() => document.querySelector('input[name="title-editor"], input[aria-label="Chat title"]'));
    if (!editor || !stillSame() || editor.value?.trim() !== oldTitle) return false;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    if (!setter) return false;
    setter.call(editor, newTitle);
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    await pause(75);
    if (editor.matches?.('[data-inline-rename-input="true"]')) {
      // The current ChatGPT header commits its inline title on Enter.
      if (!stillSame() || editor.value !== newTitle) return false;
      editor.dispatchEvent(new KeyboardEvent('keydown', {
        bubbles: true, cancelable: true, key: 'Enter', code: 'Enter',
      }));
    } else {
      const save = await waitFor(() => [...(editor.closest('[role="dialog"]')?.querySelectorAll('button[type="submit"]') ?? [])]
        .find(button => button.textContent?.trim() === 'Save' && !button.disabled));
      if (!save || !stillSame() || editor.value !== newTitle) return false;
      save.click();
    }
    for (let i = 0; i < 10; i++) {
      await pause(200);
      if (location.pathname !== path) break;
      if (document.title === newTitle) return true;
    }
    return false; // Never retry an uncertain title write.
  }

  function maybeNameNewChat() {
    if (!newChatLanding || !newChatSubmitted || !firstSubmittedAtMs ||
        autoTitleAttempted || titleProposalInFlight || manualTitleEdit) return;
    const path = location.pathname;
    if (isLanding(path) || path === landingPath || !/\/c\/[0-9a-f-]{36}\/?$/i.test(path)) return;
    if (titleTargetPath && path !== titleTargetPath) return;
    titleTargetPath = path;
    if (document.querySelector('[data-testid="stop-button"]') ||
        !document.querySelector('[data-conversation-role="assistant"], [data-message-author-role="assistant"]')) return;
    const originalTitle = (document.title || '').trim();
    if (!originalTitle || /^(?:new chat|chatgpt)$/i.test(originalTitle)) return;
    if (originalTitle !== lastObservedTitle) {
      lastObservedTitle = originalTitle;
      titleStableSinceMs = Date.now();
    }
    if (Date.now() - titleStableSinceMs < 1800) {
      clearTimeout(titleWaitTimer);
      titleWaitTimer = setTimeout(maybeNameNewChat, 1900);
      return;
    }
    clearTimeout(titleWaitTimer);
    const root = /^\/c\/[0-9a-f-]{36}\/?$/i.test(path);
    if (titlePredecessorUrl && titleHandoffDestination !== path) return;
    const firstUser = document.querySelector('[data-user-message-bubble="true"]')?.innerText || '';
    if (root && (firstSubmittedPath !== '/' || !titleAccount ||
        (titleAccount.path !== '/' && titleAccount.path !== path) ||
        (!titlePredecessorUrl && (!firstSubmittedText || normalizeTitlePrompt(firstUser) !== firstSubmittedText)))) return;
    if (lastProposedTitle === originalTitle || document.querySelector('form [role="textbox"]')?.innerText?.trim()) return;
    lastProposedTitle = originalTitle;
    titleProposalInFlight = true;
    void (async () => {
      if (location.pathname !== path || document.title !== originalTitle || manualTitleEdit) return;
      const handoff = /^(?:continue the unfinished work|take over from this chat|resume (?:this|the) (?:chat|conversation))/i.test(firstUser.trim());
      const predecessorUrl = titlePredecessorUrl ?? (handoff ? firstUser.match(/https:\/\/chatgpt\.com\/(?:g\/[^\s)]+?\/)?c\/[0-9a-f-]{36}/i)?.[0] : null);
      const result = await send({ type: 'hstryAutoTitleProposal', url: location.href,
        title: originalTitle, openedAtMs: firstSubmittedAtMs,
        predecessorUrl, nativeAccountId: root ? titleAccount.accountId : null });
      if (result?.retryable && titlePredecessorUrl && !autoTitleAttempted &&
          !manualTitleEdit && location.pathname === path && document.title === originalTitle) {
        if (titleLookupRetries < 3) {
          clearTimeout(titleRetryTimer);
          titleRetryTimer = setTimeout(() => {
            if (autoTitleAttempted || manualTitleEdit || location.pathname !== path ||
                titleTargetPath !== path || document.title !== originalTitle ||
                lastProposedTitle !== originalTitle || titleHandoffDestination !== path) return;
            lastProposedTitle = null;
            maybeNameNewChat();
          }, [2500, 8000, 20000][titleLookupRetries++]);
        } else {
          fallbackBanner('HSTRY continued this chat, but could not verify a project title in the archive. Your chat is unchanged.');
        }
        return;
      }
      if (result?.ok && result.title && result.title !== originalTitle && !manualTitleEdit &&
          location.pathname === path && document.title === originalTitle) {
        // Never retry a native write, even if its response is uncertain.
        autoTitleAttempted = true;
        const renamed = await renameUsingChatGPT(originalTitle, result.title, path);
        if (!renamed && !manualTitleEdit && location.pathname === path && document.title === originalTitle) {
          fallbackBanner('HSTRY could not confirm the title. Suggested name is ' + result.title);
        }
      }
    })().catch(() => {}).finally(() => {
      titleProposalInFlight = false;
      // The native title can change while a read-only proposal is in flight.
      if (!autoTitleAttempted && location.pathname === path && document.title !== originalTitle) scheduleWarningCheck();
    }); // UI changes fail closed; never affect history capture.
  }

  const normalizeTitlePrompt = text => String(text || '').replace(/\s+/g, ' ').trim();
  function rememberFirstTitleSubmit() {
    if (firstSubmittedAtMs) return;
    firstSubmittedAtMs = Date.now();
    firstSubmittedPath = location.pathname;
    if (firstSubmittedPath === '/') {
      const editor = editableElement();
      firstSubmittedText = normalizeTitlePrompt(editor?.value || editor?.textContent);
    }
  }

  // Only a real user submission may automatically recover a generic error.
  // Programmatic HSTRY handoff sends and historical errors stay manual.
  document.addEventListener('click', event => {
    if (event.isTrusted && event.target?.closest?.('button[data-testid="send-button"], '+
        'button[aria-label="Send prompt"], button[aria-label="Send message"], '+
        'button[aria-label="Send"]')) {
      submittedPath = location.pathname;
      if (newChatLanding && isLanding(location.pathname)) {
        newChatSubmitted = true;
        rememberFirstTitleSubmit();
      }
    }
  }, true);
  document.addEventListener('keydown', event => {
    if (event.isTrusted && event.key === 'Enter' && !event.shiftKey && !event.ctrlKey &&
        !event.metaKey && !event.altKey && !event.isComposing &&
        event.target?.closest?.('#prompt-textarea, [data-testid="prompt-textarea"], '+
          '[contenteditable="true"][data-composer-markdown], '+
          '[data-composer-body] [contenteditable="true"][role="textbox"], '+
          'textarea[placeholder*="Message"]')) {
      submittedPath = location.pathname;
      if (newChatLanding && isLanding(location.pathname)) {
        newChatSubmitted = true;
        rememberFirstTitleSubmit();
      }
    }
  }, true);

  const send = msg => new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(msg, response => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve(response);
      });
    } catch (err) { reject(err); }
  });

  let lastStatusPath = null, lastStatusAt = 0, checkingStatus = false;
  async function showContinuationStatus() {
    const path = location.pathname;
    const old = document.getElementById('hstry-open-continuation');
    if (!/\/c\/[0-9a-f-]{36}\/?$/i.test(path)) {
      old?.remove();
      return;
    }
    if (checkingStatus || (lastStatusPath === path && Date.now() - lastStatusAt < 12_000)) return;
    lastStatusPath = path;
    lastStatusAt = Date.now();
    checkingStatus = true;
    let result;
    try {
      result = await send({ type: 'HSTRY_TAKEOVER_STATUS', sourceUrl: location.href });
    } catch { checkingStatus = false; return; }
    checkingStatus = false;
    if (location.pathname !== path) return;
    if (!result?.ok || !result.found) { old?.remove(); return; }
    const canOpen = result.status === 'completed' && result.hasDestination;
    const canRecover = result.status === 'started' && result.recoveryEligible === true;
    let button = document.getElementById('hstry-open-continuation');
    if (!button) {
      button = document.createElement('button');
      button.id = 'hstry-open-continuation';
      button.type = 'button';
      button.style.cssText = 'position:fixed;right:20px;bottom:145px;z-index:999999;'+
        'padding:9px 16px;border-radius:24px;border:1px solid #7d9e88;'+
        'background:#305e46;color:white;cursor:pointer;font:14px sans-serif';
      button.addEventListener('click', async () => {
        if (button.disabled) return;
        if (button.hstryRecoverOrphan === true) {
          if (!window.confirm('HSTRY cannot verify the previous continuation. It may already exist. Check for an existing successor before creating another. Start a new continuation anyway?')) return;
          await startTakeover(button, false, true);
          return;
        }
        button.disabled = true;
        button.textContent = 'Opening continuation...';
        let timer;
        try {
          const response = await Promise.race([
            send({ type: 'HSTRY_TAKEOVER_OPEN', sourceUrl: location.href }),
            new Promise((_, reject) => { timer = setTimeout(() =>
              reject(new Error('HSTRY did not confirm the continuation tab.')), 30_000); }),
          ]);
          if (!response?.ok) throw new Error(response?.error || 'Cannot open continuation');
          button.textContent = 'Continuation opened';
        } catch (error) {
          button.disabled = false;
          button.textContent = 'Open continuation';
          fallbackBanner('HSTRY: ' + String(error?.message || error));
        } finally { clearTimeout(timer); }
      });
      document.body.append(button);
    }
    button.disabled = !(canOpen || canRecover);
    button.hstryRecoverOrphan = canRecover;
    button.textContent = canOpen ? 'Open continuation' : canRecover ? 'Recover unconfirmed continuation' :
      result.status === 'completed' ? 'Continuation recorded (link missing)' : 'Continuation pending';
    button.title = canOpen ? 'Focus the continuation tab or reopen it in a new tab' :
      canRecover ? 'The original tab and intent expired. Confirm before starting another chat.' :
      'No verified destination URL is stored. HSTRY will not guess or create a duplicate.';
  }

  function hasUnsentAttachments() {
    return [...document.querySelectorAll('input[type="file"]')].some(input => input.files?.length) ||
      !!document.querySelector?.('[aria-label="Remove attachment"], [data-testid="attachment-preview"]');
  }

  function hasUnsentComposer() {
    const editor = editableElement();
    return !!(editor?.value || editor?.textContent || '').trim() || hasUnsentAttachments();
  }

  async function startTakeover(btn, automatic = false, recoverOrphan = false) {
    if (btn.disabled) return;
    if (serverLimitPath === location.pathname && rejectedTooLong) {
      fallbackBanner('HSTRY paused: the rejected message could not be preserved safely. Copy it before continuing.');
      return;
    }
    if (serverLimitPath === location.pathname && rejectedHasAttachments && automatic) {
      fallbackBanner('HSTRY paused: the rejected submission contained attachments. Reattach them manually before continuing.');
      return;
    }
    if (hasUnsentComposer()) {
      fallbackBanner('HSTRY paused: save or send the unsent draft or attachment before continuing.');
      return;
    }
    const sourcePath = location.pathname;
    const requestedSource = location.href;
    const modelButton = document.querySelector('button[aria-label="Select ChatGPT model"]');
    const sourceModel = comparableText(modelButton?.innerText || modelButton?.textContent);
    const modelLabel = REQUIRED_HANDOFF_MODEL;
    if (!sourceModel || sourceModel.length > 80 || modelButton?.disabled) {
      fallbackBanner('HSTRY paused: select the required ChatGPT model before continuing.');
      return;
    }
    const attempt = ++startAttempt;
    btn.disabled = true;
    btn.textContent = 'Opening continuation...';
    let startTimeout;
    try {
      const result = await Promise.race([
        send({ type: 'HSTRY_TAKEOVER_START', automatic, recoverOrphan, sourceUrl: requestedSource,
          failedMessage: serverLimitPath === sourcePath ? rejectedMessage : '',
          missingAttachments: serverLimitPath === sourcePath && rejectedHasAttachments }),
        new Promise(resolve => { startTimeout = setTimeout(async () => {
          if (attempt !== startAttempt || location.href !== requestedSource) return;
          // Do not abandon a delayed reply. A read-only receipt check also
          // recovers an acknowledgement that never reached this content script.
          btn.disabled = false;
          btn.textContent = 'Resume continuation';
          try {
            const status = await send({ type: 'HSTRY_TAKEOVER_STATUS', sourceUrl: requestedSource, resumePending: true });
            if (status?.ok && status.resume) resolve({ ok: true, ...status.resume });
          } catch { /* A later START reply or explicit retry remains eligible. */ }
        }, 30_000); }),
      ]);
      if (attempt !== startAttempt || location.href !== requestedSource) return;
      if (!result?.ok) throw new Error(result?.error || 'Unable to open the new chat');
      if (hasUnsentComposer()) throw new Error('Save or send the new draft or attachment before continuing.');
      if (result.existing) {
        btn.textContent = result.completed ? 'Continuation already completed' : 'Continuation already opened';
      } else {
        const projectPath = location.pathname.replace(/\/c\/[0-9a-f-]{36}$/i, '') || '/';
        const expected = 'https://chatgpt.com' + projectPath;
        if (result.landingUrl !== expected) throw new Error('HSTRY destination does not match this chat project');
        if (typeof result.intentToken !== 'string' ||
            typeof result.sourceUrl !== 'string') {
          throw new Error('HSTRY did not bind the continuation to its source.');
        }
        const sourceUrl = new URL(location.href);
        sourceUrl.search = '';
        sourceUrl.hash = '';
        if (result.sourceUrl !== sourceUrl.href) {
          throw new Error('HSTRY source changed before handoff navigation.');
        }
        sessionStorage.setItem(INTENT_KEY, JSON.stringify({
          token: result.intentToken, sourceUrl: result.sourceUrl,
          landingUrl: expected, at: result.intentCreatedAt ?? Date.now(),
          ...(modelLabel ? { modelLabel } : {}),
        }));
        btn.disabled = true;
        btn.textContent = 'Continuing in this tab';
        // If navigation is blocked, leave the existing saved handoff retryable.
        setTimeout(() => {
          if (attempt === startAttempt && location.pathname === sourcePath) {
            btn.disabled = false;
            btn.textContent = 'Continue with HSTRY';
            fallbackBanner('HSTRY saved the handoff, but this tab did not navigate. Check before retrying.');
          }
        }, 30_000);
        location.assign(expected);
      }
    } catch (err) {
      if (attempt !== startAttempt || location.href !== requestedSource) return;
      btn.disabled = false;
      btn.textContent = 'Continue with HSTRY';
      const message = String(err?.message || err);
      btn.title = message;
      if (!retryOnce &&
          (/extension context invalidated/i.test(message) || !chrome.runtime?.id)) {
        // One reload restores a current extension context. A tab-local marker
        // resumes this user-initiated action exactly once after navigation.
        try {
          sessionStorage.setItem(RETRY_KEY, JSON.stringify({
            path: location.pathname, at: Date.now(), automatic,
            serverLimit: serverLimitPath === location.pathname,
            failedMessage: serverLimitPath === location.pathname ? rejectedMessage : '',
            missingAttachments: rejectedHasAttachments, oversized: rejectedTooLong,
          }));
          location.reload();
          return;
        } catch { /* Do not reload if the marker could not be stored. */ }
      }
      fallbackBanner(/extension context invalidated/i.test(message)
        ? 'HSTRY was updated but the extension is still unavailable. Refresh this chat and try again.'
        : 'HSTRY takeover: ' + message);
    } finally {
      clearTimeout(startTimeout);
    }
  }

  function autoContinue(btn) {
    if (autoAttemptedPath === location.pathname) return;
    const active = document.visibilityState === 'visible' && document.hasFocus();
    if (submittedPath === location.pathname || active) {
      autoAttemptedPath = location.pathname;
      submittedPath = null;
      void startTakeover(btn, true);
    }
  }

  function detectLimit() {
    if (!/\/c\/[0-9a-f-]{36}/i.test(location.pathname)) return;
    const serverLimit = serverLimitPath === location.pathname;
    const pageText = document.body?.textContent || '';
    if (!serverLimit && !WARNING.test(pageText) && !/unknown error/i.test(pageText)) return;
    const native = [...document.querySelectorAll('button, a')].find(node =>
      /start new chat/i.test(node.textContent || ''));
    // ChatGPT can show the terminal warning as an alert without any link.
    const plainWarning = !native && [...document.querySelectorAll('[role="alert"]')].find(node =>
      (node.textContent || '').length < 500 && WARNING.test(node.textContent || '') &&
      node.getBoundingClientRect().height > 0);
    if (!native && !serverLimit && !plainWarning) return;
    // Only generic terminal errors following a trusted submission may auto-continue.
    // Existing errors and programmatic submissions remain manual.
    // DOM textContent joins adjacent labels ('Unknown errorStart new chat').
    // Rendered innerText preserves the visual line break between the labels.
    const terminalError = node => {
      const text = node?.innerText || node?.textContent || '';
      return /\bunknown error\b/i.test(text) && /start new chat/i.test(text);
    };
    let panel = native?.parentElement || plainWarning || null;
    for (let i = 0; i < 5 && panel && !WARNING.test(panel.textContent || '') &&
        !terminalError(panel); i++) {
      panel = panel.parentElement;
    }
    if (!serverLimit && (!panel || (panel.textContent || '').length > 1500)) return;
    const explicitLimit = serverLimit || WARNING.test(panel?.textContent || '');
    const newTerminalError = !explicitLimit && submittedPath === location.pathname && terminalError(panel);
    if (!explicitLimit && !terminalError(panel)) return;
    const existing = document.getElementById('hstry-continue-chat');
    if (existing) { if (explicitLimit || newTerminalError) autoContinue(existing); return; }
    const btn = document.createElement('button');
    btn.id = 'hstry-continue-chat';
    btn.type = 'button';
    btn.textContent = 'Continue with HSTRY';
    btn.title = 'Continue in this tab from your HSTRY archive';
    btn.style.cssText = 'margin:8px 8px 8px 0;padding:9px 16px;border-radius:24px;'+
      'border:1px solid #7d9e88;background:#305e46;color:#fff;cursor:pointer;'+
      'font:inherit;font-size:14px;';
    btn.addEventListener('click', event => {
      event.preventDefault();
      void startTakeover(btn);
    });
    if (native) native.insertAdjacentElement('afterend', btn);
    else {
      btn.style.cssText += 'position:fixed;right:20px;bottom:85px;z-index:999999;';
      document.body.append(btn);
    }
    if (explicitLimit || newTerminalError) autoContinue(btn);
  }

  function editableElement() {
    const matches = document.querySelectorAll(
      '#prompt-textarea, [data-testid="prompt-textarea"], '+
      '[contenteditable="true"][data-composer-markdown], '+
      '[data-composer-body] [contenteditable="true"][role="textbox"], '+
      'textarea[placeholder*="Message"], [contenteditable="true"][data-placeholder]');
    return [...matches].find(el => el.getBoundingClientRect().width > 0 &&
      el.getBoundingClientRect().height > 0 && !el.hasAttribute('disabled')) || null;
  }

  const composerText = el => el instanceof HTMLTextAreaElement
    ? el.value : el.innerText ?? el.textContent ?? '';
  const comparableText = value => String(value || '').replace(/\s+/g, ' ').trim();

  function matchesSourceModel(label) {
    if (!label) return false;
    const picker = document.querySelector('button[aria-label="Select ChatGPT model"]');
    return !!picker && !picker.disabled &&
      comparableText(picker.innerText || picker.textContent) === label;
  }

  // A source chat may use Medium; select Extra High in its child before Send.
  async function ensureHandoffModel(intent, editor) {
    if (intent.modelLabel !== REQUIRED_HANDOFF_MODEL) {
      throw new Error('Legacy handoff model is unverified; do not send automatically');
    }
    // The first-chat picker can show a transient Extra High label. Re-select
    // it through the native menu even when that label already matches.
    const originalDraft = composerText(editor);
    const active = el => !!el && !el.closest('[inert],[hidden],[aria-hidden="true"]') &&
      el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
    const visible = selector => [...document.querySelectorAll(selector)].filter(active);
    const exactlyOne = selector => {
      const elements = visible(selector);
      if (elements.length !== 1 || elements[0].disabled ||
          elements[0].getAttribute('aria-disabled') === 'true') {
        throw new Error('Required ChatGPT model control is unavailable');
      }
      return elements[0];
    };
    const check = () => {
      const current = readSourceIntent();
      if (current?.token !== intent.token || current.sourceUrl !== intent.sourceUrl ||
          !onHandoffLanding(new URL(intent.landingUrl).pathname) ||
          editableElement() !== editor || composerText(editor) !== originalDraft ||
          hasUnsentAttachments()) {
        throw new Error('Destination changed during automatic model selection');
      }
    };
    // The landing composer mounts independently of the picker and its
    // submenus. Wait in the same attempt. Never repeat a menu click here.
    const readyControl = async (selector, label, limit = 24) => {
      for (let i = 0; i < limit; i++) {
        check();
        const items = visible(selector);
        if (items.length > 1) throw new Error('Multiple controls for ' + label);
        const control = items[0];
        if (control && !control.disabled && control.getAttribute('aria-disabled') !== 'true') return control;
        if (i === 2) fallbackBanner('HSTRY is waiting for ' + label + '. The same continuation will resume automatically. No message has been sent.');
        await pause(250);
      }
      throw new Error('Still waiting for ' + label);
    };
    let opened = false;
    try {
      const picker = await readyControl('button[aria-label="Select ChatGPT model"]', 'the model picker', 120);
      check();
      if (picker.getAttribute('aria-expanded') !== 'true') {
        picker.click();
        opened = true;
        await pause(180);
      }
      check();
      // A loading menu is neither a missing option nor a denial.
      for (let n = 0; n < 24 && !visible('[role="menuitemradio"]').length &&
           !visible('[role="menuitem"][aria-label="Select model"]').length; n++) {
        await pause(150);
        check();
      }
      if (!visible('[role="menuitemradio"]').length) {
        const submenu = await readyControl('[role="menuitem"][aria-label="Select model"]', 'the model menu');
        check();
        submenu.click();
        await pause(180);
        check();
      }
      for (let n = 0; n < 24 && !visible('[role="menuitemradio"]').length; n++) {
        await pause(150);
        check();
      }
      if (!visible('[role="menuitemradio"]').length) throw new Error('Still waiting for model choices');
      const six = visible('[role="menuitemradio"]')
        .filter(el => comparableText(el.innerText || el.textContent) === 'GPT-6');
      if (six.length !== 1 || six[0].disabled || six[0].getAttribute?.('aria-disabled') === 'true') {
        throw new Error('Exactly one GPT-6 option is required');
      }
      check();
      six[0].click();
      await pause(180);
      let verifiedPower = false;
      for (let i = 0; i < 5; i++) {
        check();
        const control = await readyControl('[aria-label="Power"][data-reasoning-slider]', 'the reasoning slider');
        check();
        const slider = control.querySelector('[role="slider"]');
        const value = Number(slider?.getAttribute('aria-valuenow'));
        const max = Number(slider?.getAttribute('aria-valuemax'));
        const description = (control.getAttribute('aria-describedby') || '')
          .split(' ').map(id => document.getElementById(id)?.textContent || '').join(' ');
        if (!Number.isInteger(value) || value < 0 || value > 4 || ![3, 4].includes(max)) {
          throw new Error('Unknown ChatGPT reasoning power');
        }
        if (value === 3) {
          if (!/^Extra High,\s*4 of [45]\./.test(description)) {
            throw new Error('Extra High reasoning is not verified');
          }
          verifiedPower = true;
          break;
        }
        const key = value > 3 ? 'ArrowLeft' : 'ArrowRight';
        control.dispatchEvent(new KeyboardEvent('keydown',
          { key, code: key, bubbles: true, cancelable: true }));
        await pause(120);
      }
      if (!verifiedPower) throw new Error('Extra High reasoning could not be verified');
      if (picker.getAttribute('aria-expanded') === 'true') {
        exactlyOne('[role="menu"]').dispatchEvent(new KeyboardEvent('keydown',
          { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        await pause(180);
      }
      check();
      if (!matchesSourceModel(REQUIRED_HANDOFF_MODEL)) {
        throw new Error('GPT-6 Extra High was not selected');
      }
    } catch (error) {
      if (opened) {
        try {
          const menus = visible('[role="menu"]');
          if (menus.length === 1) menus[0].dispatchEvent(new KeyboardEvent('keydown',
            { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
        } catch { /* Preserve the draft and fail before Send. */ }
      }
      throw error;
    }
  }

  function enterPrompt(el, prompt) {
    el.focus();
    if (el instanceof HTMLTextAreaElement) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
      setValue.call(el, prompt);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
      // React/ProseMirror editors listen for native insertion/input events.
      if (!document.execCommand('insertText', false, prompt)) {
        el.textContent = prompt;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: prompt }));
      }
    }
    return (el.value || el.textContent || '').includes(prompt.slice(0, 32));
  }

  function sendButton() {
    const candidates = document.querySelectorAll(
      'button[data-testid="send-button"], button[aria-label="Send prompt"], '+
      'button[aria-label="Send message"], button[aria-label="Send"]');
    return [...candidates].find(b => !b.disabled && b.getBoundingClientRect().width > 0) || null;
  }

  function installHstryNoticeControls(){
 const key='__hstryNoticeControlsV1',id='hstry-takeover-feedback';
 if(globalThis[key])return {installed:true,alreadyInstalled:true,noticePresent:!!document.getElementById(id)};
 const state={identity:null,dismissed:null,timer:null,url:location.href};
 const identityFor=text=>{
  let intent='';try{intent=JSON.parse(sessionStorage.getItem('hstry.takeover.sourceIntent')||'null')?.token||''}catch{}
  return JSON.stringify([location.href,text,intent]);
 };
 const dismiss=(banner,identity)=>{if(state.identity===identity)state.dismissed=identity;clearTimeout(state.timer);banner?.remove()};
 const show=value=>{
  const text=typeof value==='string'?value.trim():'';if(!text)return;
  let banner=document.getElementById(id);const identity=identityFor(text);
  if(state.dismissed===identity){banner?.remove();return}
  if(banner?.dataset.hstryNoticeUi==='1'&&state.identity===identity)return;
  state.identity=identity;state.dismissed=null;state.url=location.href;clearTimeout(state.timer);
  if(!banner){banner=document.createElement('div');banner.id=id;document.body.append(banner)}
  const existingAt=Number(banner.dataset.hstryNoticeCreatedAt);
  const existingText=(banner.querySelector('[data-hstry-notice-message]')?.textContent||banner.textContent||'').trim();
  const createdAt=existingText===text&&Number.isFinite(existingAt)&&existingAt>0?existingAt:Date.now();
  banner.dataset.hstryNoticeUi='1';banner.dataset.hstryNoticeCreatedAt=String(createdAt);banner.dataset.hstryNoticeUrl=location.href;
  banner.setAttribute('role','status');banner.setAttribute('aria-live','polite');
  banner.style.cssText='position:fixed;right:16px;top:76px;bottom:auto;z-index:999999;box-sizing:border-box;max-width:min(340px,calc(100vw - 32px));padding:12px 44px 12px 14px;background:#274735;color:#fff;border-radius:12px;box-shadow:0 4px 20px #0004;font:14px/1.45 sans-serif';
  const message=document.createElement('span');message.dataset.hstryNoticeMessage='true';message.textContent=text;message.style.cssText='display:block;max-height:9em;overflow:auto;overflow-wrap:anywhere';
  const close=document.createElement('button');close.type='button';close.textContent='×';close.setAttribute('aria-label','Dismiss HSTRY notice');close.title='Dismiss notice';
  close.style.cssText='position:absolute;right:8px;top:8px;width:28px;height:28px;display:grid;place-items:center;padding:0;border:1px solid #ffffff66;border-radius:6px;background:transparent;color:#fff;font:22px/1 sans-serif;cursor:pointer';
  close.addEventListener('click',event=>{event.stopPropagation();dismiss(banner,identity)});
  banner.replaceChildren(message,close);
  const remaining=Math.max(0,20000-(Date.now()-createdAt));
  state.timer=setTimeout(()=>dismiss(banner,identity),remaining);
 };
 const upgrade=()=>{
  const banner=document.getElementById(id);if(!banner)return;
  if(banner.dataset.hstryNoticeUrl&&banner.dataset.hstryNoticeUrl!==location.href){dismiss(banner,state.identity);return}
  if(banner.dataset.hstryNoticeUi==='1')return;
  show(banner.textContent||'');
 };
 const observer=new MutationObserver(upgrade);observer.observe(document.body,{childList:true});
 const onRoute=()=>{if(state.url!==location.href){const b=document.getElementById(id);if(b)dismiss(b,state.identity);state.url=location.href}};
 addEventListener('popstate',onRoute);addEventListener('hashchange',onRoute);
 globalThis[key]={show,version:1};upgrade();
 return {installed:true,noticePresent:!!document.getElementById(id),expiresAfterSeconds:20,routeScoped:true};
}

  function fallbackBanner(text) {
    installHstryNoticeControls();
    globalThis.__hstryNoticeControlsV1.show(text);
  }

  function onHandoffLanding(landingPath) {
    if (typeof landingPath !== 'string' || !landingPath.startsWith('/')) return false;
    const path = location.pathname.replace(/\/$/, '') || '/';
    const expected = landingPath.replace(/\/$/, '') || '/';
    return path === expected || (expected !== '/' && path === expected + '/project');
  }

  function firstSubmittedPrompt() {
    const bubble = document.querySelector('[data-user-message-bubble="true"]') ||
      document.querySelector('[data-message-author-role="user"]');
    // Use the same message body as live-content.js; collapsed-bubble controls
    // are presentation, and must not be appended to the submitted instruction.
    const body = bubble?.querySelector?.('.whitespace-pre-wrap') || bubble;
    return comparableText(body?.innerText || body?.textContent);
  }

  let lastReceiptAttempt = '', lastReceiptAttemptAt = 0;
  async function reconcileSubmittedHandoff() {
    if (handoffStarted || checkingHandoff) return;
    const intent = readSourceIntent(true);
    if (!intent) return;
    const path = location.pathname, sourcePath = new URL(intent.sourceUrl).pathname;
    if (!/\/c\/[0-9a-f-]{36}\/?$/i.test(path) || path === sourcePath ||
        path.replace(/\/c\/[^/]+\/?$/, '') !== sourcePath.replace(/\/c\/[^/]+\/?$/, '')) return;
    const observedPrompt = firstSubmittedPrompt();
    if (!observedPrompt) return;
    const key = JSON.stringify([intent.token, path, observedPrompt]);
    if (key === lastReceiptAttempt && Date.now() - lastReceiptAttemptAt < 12_000) return;
    lastReceiptAttempt = key; lastReceiptAttemptAt = Date.now(); checkingHandoff = true;
    try {
      const done = await send({ type: 'HSTRY_TAKEOVER_DONE', pagePath: path,
        sourceUrl: intent.sourceUrl, intentToken: intent.token, observedPrompt });
      const current = readSourceIntent(true);
      if (done?.ok && done.completed && location.pathname === path &&
          current?.token === intent.token && current?.sourceUrl === intent.sourceUrl) {
        // Late DONE has the same naming obligation as the fast path.
        // Reuse only this page's original submission and account evidence.
        if (newChatLanding && titlePredecessorUrl === intent.sourceUrl &&
            firstSubmittedAtMs && current.sendAttemptedAt) {
          newChatSubmitted = true;
          titleHandoffDestination = path;
          queueTitleCheck();
        }
        sessionStorage.removeItem(INTENT_KEY);
        document.getElementById('hstry-takeover-feedback')?.remove();
      }
    } catch { /* Preserve the pending receipt and never submit again. */ }
    finally { checkingHandoff = false; }
  }

  async function takeOverIfPending() {
    await reconcileSubmittedHandoff();
    if (handoffStarted || checkingHandoff ||
        (resumeWhenComposerReady && !editableElement())) return;
    const intent = readSourceIntent();
    if (!intent || !onHandoffLanding(new URL(intent.landingUrl).pathname)) return;
    checkingHandoff = true;
    let result;
    try { result = await send({ type:'HSTRY_TAKEOVER_POLL', pagePath: location.pathname,
      intentToken: intent.token, sourceUrl: intent.sourceUrl }); }
    catch { checkingHandoff = false; return; }
    checkingHandoff = false;
    if (!result?.ok || !result.found || handoffStarted) return;
    if (result.original !== intent.sourceUrl || result.intentToken !== intent.token) {
      fallbackBanner('HSTRY blocked a continuation from an unrelated conversation.');
      return;
    }
    // A click may have reached ChatGPT even if the page never navigated.
    // Resume receipt verification, but never click Send a second time.
    if (intent.sendAttemptedAt) {
      fallbackBanner('HSTRY cannot verify an earlier Send. Inspect the destination; do not resend automatically.');
      return;
    }
    // A worker response can arrive after an SPA navigation to another project.
    if (!onHandoffLanding(result.landingPath)) {
      resumeWhenComposerReady = true;
      return;
    }
    handoffStarted = true;
    const prompt = result.prompt;
    if (typeof prompt !== 'string' || prompt.split('\n')[1] !== intent.sourceUrl) {
      fallbackBanner('HSTRY blocked: the saved prompt does not match this source conversation.');
      return;
    }
    const expectedPrompt = comparableText(prompt);
    let clicked = false;
    try {
      const editor = editableElement();
      if (!editor) {
        // ChatGPT may render its composer after the page has loaded.
        // Keep the pending handoff and resume on the existing DOM observer.
        resumeWhenComposerReady = true;
        handoffStarted = false;
        scheduleWarningCheck();
        return;
      }
      resumeWhenComposerReady = false;
      if (!onHandoffLanding(result.landingPath)) throw new Error('Destination project changed before composing');
      const prepared = intent.preparedBy === version && intent.preparedFor === intent.token &&
        comparableText(composerText(editor)) === expectedPrompt;
      if (hasUnsentAttachments() || (!prepared && hasUnsentComposer())) {
        throw new Error('Destination composer contains an existing draft; continuation paused');
      }
      await ensureHandoffModel(intent, editor);
      document.getElementById('hstry-takeover-feedback')?.remove();
      if (!prepared && !enterPrompt(editor, prompt)) {
        throw new Error('ChatGPT did not accept the takeover text');
      }
      // React/ProseMirror can restore another draft after insertion.
      await pause(350);
      if (!onHandoffLanding(result.landingPath) || editableElement() !== editor ||
          comparableText(composerText(editor)) !== expectedPrompt) {
        throw new Error('Destination composer changed the continuation; nothing was sent');
      }
      if (!prepared) {
        const current = readSourceIntent();
        if (current?.token !== intent.token) throw new Error('Source intent changed before preparing Send');
        // This is the existing source intent, not a second handoff store.
        sessionStorage.setItem(INTENT_KEY, JSON.stringify({
          ...current, preparedBy: version, preparedFor: intent.token,
        }));
      }
      // A background project landing can enable Send minutes after the
      // composer appears. Wait only within the original 30-minute intent TTL.
      let button;
      while (readSourceIntent()?.token === intent.token) {
        if (!onHandoffLanding(result.landingPath) || editableElement() !== editor ||
            comparableText(composerText(editor)) !== expectedPrompt || hasUnsentAttachments()) {
          throw new Error('Destination composer changed the continuation; nothing was sent');
        }
        button = matchesSourceModel(intent.modelLabel) ? sendButton() : null;
        if (button) break;
        await pause(250);
      }
      if (!button) throw new Error('HSTRY kept the draft but ChatGPT never enabled Send before the intent expired');
      const currentIntent = readSourceIntent();
      if (currentIntent?.token !== intent.token || currentIntent?.sourceUrl !== intent.sourceUrl) {
        fallbackBanner('HSTRY blocked: the source intent changed before Send. Nothing was submitted.');
        return;
      }
      if (!onHandoffLanding(result.landingPath) || editableElement() !== editor ||
          comparableText(composerText(editor)) !== expectedPrompt ||
          (editor.closest?.('form') && editor.closest('form') !== button.closest?.('form'))) {
        throw new Error('Destination composer changed the continuation; nothing was sent');
      }
      if (!matchesSourceModel(intent.modelLabel)) {
        throw new Error('Selected ChatGPT model changed before Send; nothing was sent');
      }
      // Persist the *attempt* before the native click. After a crash or
      // reload, receipt reconciliation can run but sending cannot repeat.
      sessionStorage.setItem(INTENT_KEY, JSON.stringify({
        ...currentIntent, sendAttemptedAt: Date.now(),
      }));
      const handoffSubmitAtMs = Date.now();
      if (newChatLanding) {
        firstSubmittedAtMs ??= handoffSubmitAtMs;
        firstSubmittedPath ??= location.pathname;
        titlePredecessorUrl = intent.sourceUrl;
      }
      clicked = true;
      button.click();
      // A native click alone is not a successful submission. Keep the handoff
      // pending if ChatGPT leaves the instruction in the composer.
      let submitted = false;
      for (let i = 0; i < 40; i++) {
        if (!onHandoffLanding(result.landingPath) ||
            comparableText(composerText(editor)) !== expectedPrompt) {
          submitted = true;
          break;
        }
        await pause(250);
      }
      if (!submitted) throw new Error('Takeover text remains in the composer; submission is unverified');
      if (newChatLanding) {
        newChatSubmitted = true;
        firstSubmittedAtMs ??= handoffSubmitAtMs;
        scheduleWarningCheck();
      }
      for (let i = 0; i < 40 && onHandoffLanding(result.landingPath); i++) await pause(250);
      if (onHandoffLanding(result.landingPath)) {
        throw new Error('ChatGPT has not created a new conversation. The handoff remains pending.');
      }
      const destinationPath = location.pathname;
      // An emptied composer or new URL does not prove which prompt was sent.
      let observedPrompt = '';
      for (let i = 0; i < 40 && location.pathname === destinationPath; i++) {
        observedPrompt = firstSubmittedPrompt();
        if (observedPrompt) break;
        await pause(250);
      }
      if (location.pathname !== destinationPath || observedPrompt !== expectedPrompt) {
        fallbackBanner('HSTRY blocked completion: the first submitted message does not match the saved source prompt. Do not resend automatically.');
        return;
      }
      let done;
      for (let i = 0; i < 40 && location.pathname === destinationPath; i++) {
        done = await send({ type:'HSTRY_TAKEOVER_DONE', pagePath: destinationPath,
          intentToken: intent.token, sourceUrl: intent.sourceUrl, observedPrompt });
        if (!done?.ok || !done.pending) break;
        await pause(250);
      }
      if (!done?.ok || !done.completed) throw new Error(done?.error || 'Continuation completion was not verified');
      titleHandoffDestination = destinationPath;
      sessionStorage.removeItem(INTENT_KEY);
      document.getElementById('hstry-takeover-feedback')?.remove();
      scheduleWarningCheck();
    } catch (e) {
      if (!clicked) {
        handoffStarted = false;
        resumeWhenComposerReady = true;
      }
      if (clicked && !onHandoffLanding(result.landingPath)) handoffStarted = false;
      const message = String(e.message || e);
      if (!clicked && /^Still waiting for /.test(message)) {
        fallbackBanner('HSTRY is waiting for ChatGPT to finish loading. This tab will retry automatically while the handoff is valid. No message has been sent.');
        return;
      }
      fallbackBanner(/Destination project changed/.test(message)
        ? 'HSTRY paused because the tab changed projects. Do not send the continuation here; return to its original project.'
        : /Destination composer/.test(message)
          ? 'HSTRY paused because the destination draft does not match the initiating chat. Do not send it; clear or save the draft first.'
          : 'HSTRY takeover: ' + message + (clicked
          ? '. A send was attempted; do not send it again until the destination is verified.'
          : '. Check the composer and source before retrying.'));
    }
  }

  chrome.runtime.onMessage.addListener(msg => {
    if (msg?.type === 'HSTRY_TAKEOVER_WAKE') takeOverIfPending();
  });

  // Existing chat tabs do not poll. Only a new-chat landing page can be a
  // handoff destination; this does not create remote network traffic.
  if (location.pathname === '/' || /^\/g\/g-p-[0-9a-f]{32}(?:-[a-z0-9-]+)?(?:\/project)?\/?$/i.test(location.pathname)) {
    let retries = 0;
    let composerWaits = 0;
    const poll = setInterval(() => {
      // A model check can still be in progress. If it pauses before
      // Send, the same landing needs this bounded wake-up timer.
      if (handoffStarted) {
        if (readSourceIntent(true)?.sendAttemptedAt || ++composerWaits > 750) clearInterval(poll);
        return;
      }
      if (checkingHandoff) {
        // Do not exhaust initial retries while a worker response is in flight.
        if (++composerWaits > 750) clearInterval(poll);
        return;
      }
      if (resumeWhenComposerReady) {
        // ChatGPT may keep mutating the page while its editor mounts.
        // DOM-only debounce can starve for minutes; do not repeat storage polls.
        if (++composerWaits > 750) {
          clearInterval(poll);
          fallbackBanner('HSTRY continuation: ChatGPT has not loaded its composer. Refresh this tab to retry.');
        } else if (editableElement()) {
          void takeOverIfPending();
        }
      } else if (++retries > 30) {
        clearInterval(poll);
      } else {
        void takeOverIfPending();
      }
    }, 800);
    takeOverIfPending();
  }

  let titleCheckTimer = null;
  function queueTitleCheck() {
    if (titleCheckTimer !== null || !newChatSubmitted || autoTitleAttempted || manualTitleEdit) return;
    // Throttle independently of the terminal-warning debounce. Continuous
    // page mutations must not postpone a ready title indefinitely.
    titleCheckTimer = setTimeout(() => {
      titleCheckTimer = null;
      maybeNameNewChat();
    }, 700);
  }
  let observer;
  function scheduleWarningCheck() {
    void reconcileSubmittedHandoff();
    // Background tabs throttle timers, but DOM changes can wake a ready composer.
    const intent = readSourceIntent();
    if (resumeWhenComposerReady && editableElement() && intent &&
        onHandoffLanding(new URL(intent.landingUrl).pathname)) {
      resumeWhenComposerReady = false;
      void takeOverIfPending();
    }
    void showContinuationStatus();
    clearTimeout(detectionTimer);
    queueTitleCheck();
    detectionTimer = setTimeout(detectLimit, 700);
  }
  window.addEventListener('hstry:native-submit-account', event => {
    const detail = event?.detail;
    if (!newChatLanding || firstSubmittedPath !== '/' || !firstSubmittedAtMs ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(detail?.accountId ?? '') ||
        !Number.isFinite(detail.requestedAt) || detail.requestedAt < firstSubmittedAtMs ||
        detail.requestedAt - firstSubmittedAtMs > 60_000 ||
        (detail.path !== '/' && detail.path !== location.pathname) ||
        (location.pathname !== '/' && !/^\/c\/[0-9a-f-]{36}\/?$/i.test(location.pathname))) return;
    titleAccount ??= { path: detail.path, accountId: detail.accountId };
    scheduleWarningCheck();
  });
  window.addEventListener('hstry:conversation-too-large', event => {
    const detail = event?.detail;
    if (!detail || detail.path !== location.pathname ||
        !/\/c\/[0-9a-f-]{36}/i.test(detail.path)) return;
    serverLimitPath = detail.path;
    rejectedMessage = typeof detail.failedMessage === 'string' &&
      detail.failedMessage.length <= 8000 ? detail.failedMessage : '';
    rejectedHasAttachments = detail.includesAttachments === true;
    rejectedTooLong = detail.oversized === true ||
      (typeof detail.failedMessage === 'string' && detail.failedMessage.length > 8000);
    detectLimit();
  });
  window.addEventListener('focus', scheduleWarningCheck);
  document.addEventListener('visibilitychange', scheduleWarningCheck);
  if (document.body) {
    observer = new MutationObserver(scheduleWarningCheck);
    observer.observe(document.body, { childList: true, subtree: true });
    const titleNode = document.querySelector('title');
    if (titleNode) observer.observe(titleNode, { childList: true, characterData: true, subtree: true });
    scheduleWarningCheck();
  }
  if (resumePending) {
    // The terminal panel may vanish on reload; the exact-path, one-shot
    // receipt, not a surviving error DOM, authorizes resuming this action.
    resumePending = false;
    submittedPath = null;
    autoAttemptedPath = location.pathname;
    void startTakeover(document.createElement('button'), reloadRecord?.automatic === true);
  }
})();
