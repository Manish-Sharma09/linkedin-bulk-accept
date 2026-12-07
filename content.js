// LinkedIn Bulk Actions — content script
// Three modes:
//   • Accept  — accept all pending invitations (skips ones with a note)
//   • Ignore  — ignore all pending invitations (skips ones with a note)
//   • Connect — send connection requests from My Network / People search
// Works through every loaded item in a fast burst, then scrolls / clicks
// "Load more" / "Next" so LinkedIn loads the next batch — no manual scrolling.

(() => {
  if (window.__lbaLoaded) return;
  window.__lbaLoaded = true;

  // ---------- settings & state ----------
  const SPEEDS = {
    turbo: { gap: [80, 180],    scroll: false, poll: 200, label: 'Turbo — bulk burst' },
    fast:  { gap: [700, 1400],  scroll: false, poll: 300, label: 'Fast — ~1 per sec' },
    safe:  { gap: [2000, 4000], scroll: true,  poll: 500, label: 'Safe — 2–4 s apart' }
  };
  const SPEED_RANK = { turbo: 0, fast: 1, safe: 2 };

  const MODES = {
    accept:  { label: 'Accept requests',          verb: 'accepted',     notes: true },
    ignore:  { label: 'Ignore requests',          verb: 'ignored',      notes: true },
    // Invites are what LinkedIn rate-limits, so Connect never goes faster than "fast".
    connect: { label: 'Send connection requests', verb: 'invites sent', notes: false, minSpeed: 'fast' }
  };

  const DEFAULTS = {
    mode: 'accept',
    speed: 'turbo',
    limits: { accept: 500, ignore: 500, connect: 25 },
    skipNotes: true,
    highlightSkipped: true,
    autoSkipNote: true      // auto-click "Send without a note" on the invite pop-up
  };
  let settings = structuredClone(DEFAULTS);
  let running = false;
  const stats = { done: 0, skipped: 0 };
  let handled = new WeakSet();
  let baselineDialogs = new Set();

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const rand = (a, b) => a + Math.random() * (b - a);
  const norm = (s) => (s || '').replace(/\s+/g, ' ').trim();
  const textOf = (el) => norm(el.innerText || el.textContent);
  const labelOf = (el) => norm(el.getAttribute('aria-label'));
  const isVisible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  try {
    chrome.storage.local.get(DEFAULTS, (s) => {
      settings = { ...structuredClone(DEFAULTS), ...s, limits: { ...DEFAULTS.limits, ...(s.limits || {}) } };
      syncInputs();
    });
  } catch (_) { /* keep defaults */ }
  const saveSettings = () => { try { chrome.storage.local.set(settings); } catch (_) {} };

  // ---------- button detection ----------
  const usable = (b) =>
    b && !b.closest('#lba-host') && !b.disabled && b.getAttribute('aria-disabled') !== 'true';

  function isAcceptButton(b) {
    if (!usable(b)) return false;
    const l = labelOf(b), t = textOf(b);
    if (/^accept\b/i.test(l) && /invit/i.test(l)) return true;          // "Accept Jane’s invitation"
    return /^accept$/i.test(t) && (!l || /^accept\b/i.test(l));          // plain "Accept"
  }

  function isIgnoreButton(b) {
    if (!usable(b)) return false;
    const l = labelOf(b), t = textOf(b);
    if (/^ignore\b/i.test(l) && /invit/i.test(l)) return true;          // "Ignore an invitation from Jane"
    return /^ignore$/i.test(t) && (!l || /^ignore\b/i.test(l));
  }

  function isConnectButton(b) {
    if (!usable(b)) return false;
    const l = labelOf(b), t = textOf(b);
    if (/^invite .+ to connect$/i.test(l)) return true;                  // "Invite Jane Doe to connect"
    return /^connect$/i.test(t) && (!l || /connect/i.test(l));
  }

  const MATCHERS = { accept: isAcceptButton, ignore: isIgnoreButton, connect: isConnectButton };
  const matcher = () => MATCHERS[settings.mode] || isAcceptButton;

  function modeButtons(root = document, visibleOnly = true) {
    const m = matcher();
    return [...root.querySelectorAll('button, a, [role="button"]')]
      .filter(m)
      .filter((b) => !visibleOnly || isVisible(b));
  }
  const freshButtons = () => modeButtons().filter((b) => !handled.has(b));

  // How many of `list` live inside `el` (stops counting at 2).
  const countIn = (el, list) => {
    let n = 0;
    for (const x of list) if (el.contains(x) && ++n > 1) break;
    return n;
  };

  // A person's card = the largest ancestor that holds only this one action button.
  function getCard(btn, all) {
    let el = btn;
    while (el.parentElement && el.parentElement !== document.body) {
      if (countIn(el.parentElement, all) > 1) return el;
      el = el.parentElement;
    }
    return el;
  }

  // Requests with a note show the message and a "Reply" action.
  function cardHasNote(card) {
    for (const el of card.querySelectorAll('button, a, [role="button"]')) {
      if (/^reply\b/i.test(labelOf(el)) || /^reply\b/i.test(textOf(el))) return true;
    }
    return !!card.querySelector(
      '[class*="custom-message"], [class*="invitation-card__message"], [class*="invitation-message"], blockquote, q'
    );
  }

  // ---------- shadow-DOM aware lookups ----------
  // LinkedIn's newer pages render pop-ups (e.g. "Add a note to your
  // invitation?") inside a shadow root such as #interop-outlet, which a normal
  // document.querySelectorAll cannot see. These helpers search those too.
  let shadowCache = [], shadowScanAt = 0;
  function shadowRoots(force = false) {
    if (force || Date.now() - shadowScanAt > 1500) {
      shadowScanAt = Date.now();
      const out = [];
      const walk = (root) => {
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot && el.id !== 'lba-host') { out.push(el.shadowRoot); walk(el.shadowRoot); }
        }
      };
      walk(document);
      shadowCache = out;
    }
    return shadowCache.filter((r) => r.host.isConnected);
  }
  function deepQueryAll(sel, force = false) {
    const res = [...document.querySelectorAll(sel)];
    for (const r of shadowRoots(force)) res.push(...r.querySelectorAll(sel));
    return res;
  }

  // ---------- dialogs ----------
  const DIALOG_SEL = '[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]';
  const openDialogs = (force = false) =>
    deepQueryAll(DIALOG_SEL, force).filter((d) => !d.closest('#lba-host') && isVisible(d));
  const newDialog = (force = false) => openDialogs(force).find((d) => !baselineDialogs.has(d));

  const isUsableBtn = (b) => isVisible(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true';
  const NO_NOTE_RE = /send without a note/i;

  // The "Send without a note" button, wherever LinkedIn rendered it.
  function findSendWithoutNote(force = false) {
    for (const d of openDialogs(force)) {
      const b = [...d.querySelectorAll('button, [role="button"]')]
        .find((x) => isUsableBtn(x) && NO_NOTE_RE.test(textOf(x) + ' ' + labelOf(x)));
      if (b) return b;
    }
    return deepQueryAll('button[aria-label*="without a note" i]').find(isUsableBtn) || null;
  }

  // Auto-close the "Add a note?" pop-up — during bulk runs AND when you click
  // Connect yourself (any LinkedIn page, incl. profiles).
  let autoSent = 0;
  setInterval(() => {
    if (!settings.autoSkipNote || document.hidden) return;
    const b = findSendWithoutNote();
    if (b) {
      b.click();
      autoSent++;
      if (!running) setStatus(`Auto-sent without a note (${autoSent} this session).`);
    }
  }, 300);

  function dismiss(d) {
    const btn = [...d.querySelectorAll('button, [role="button"]')].find((b) =>
      /dismiss|close/i.test(labelOf(b)) || /^(cancel|got it|close|not now|ok)$/i.test(textOf(b)));
    if (btn) btn.click();
    else d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  }

  const LIMIT_RE = /weekly (invitation )?limit|invitation limit|out of invitations|reached the (weekly )?limit|too many invitations/i;

  // After clicking Connect, LinkedIn may: send right away, show "Add a note?"
  // (we pick "Send without a note"), ask for an email (we skip), or show the
  // weekly limit (we stop).
  async function handleConnectDialog() {
    let saw = false;
    for (let i = 0; i < 25; i++) {
      await sleep(150);
      // Fast path: the "Send without a note" button, even inside a shadow root.
      const quick = findSendWithoutNote(i === 0);
      const d = quick ? null : newDialog(i === 0);
      if (!quick && !d) {
        if (saw || i >= 7) return 'sent';                // no pop-up within ~1s → sent directly
        continue;
      }
      saw = true;
      let send = quick;
      if (!send) {
        const btns = [...d.querySelectorAll('button, a, [role="button"]')];
        send = btns.find((b) => /^send( now| invitation)?$/i.test(textOf(b)) || /^send (now|invitation)/i.test(labelOf(b)));
      }
      const dText = d ? textOf(d) : '';

      if (send && isUsableBtn(send)) {
        send.click();
        await sleep(700);
        const after = newDialog(true);
        if (after) {
          const limited = LIMIT_RE.test(textOf(after));
          dismiss(after);
          if (limited) return 'sent-limit';
        }
        return 'sent';
      }
      if (LIMIT_RE.test(dText)) { dismiss(d); return 'limit'; }
      if (i >= 8) { dismiss(d); await sleep(300); return 'skipped'; }  // e.g. "enter their email"
    }
    const d = newDialog();
    if (d) dismiss(d);
    return 'skipped';
  }

  // ---------- loading more ----------
  const pageScroller = () => document.scrollingElement || document.documentElement;

  function scrollParentOf(el) {
    for (let p = el && el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      const oy = getComputedStyle(p).overflowY;
      if ((oy === 'auto' || oy === 'scroll' || oy === 'overlay') && p.scrollHeight > p.clientHeight + 20) return p;
    }
    return pageScroller();
  }

  function listAnchor() {
    const all = modeButtons(document, false);
    return all[all.length - 1] ||
      document.querySelector('main ul li:last-child, main [role="listitem"]:last-child, main');
  }

  // "Load more" / "Show more results" / pagination "Next" — never a "…see more" inside one card.
  function findLoadMore() {
    const re = /^(load|show|see) more\b|^more (invitations|results)$/i;
    const all = modeButtons(document, false);
    return [...document.querySelectorAll('button, a, [role="button"]')].find((b) => {
      if (b.closest('#lba-host') || !isVisible(b) || b.disabled) return false;
      const t = textOf(b), l = labelOf(b);
      const isNext = /^next\b/i.test(l || t) && !!b.closest('[class*="pagination"], nav');
      if (!isNext && (t.length > 40 || !re.test(t))) return false;
      for (let p = b.parentElement; p && p !== document.body; p = p.parentElement) {
        const n = countIn(p, all);
        if (n === 1) return false;   // inside a single card
        if (n > 1) return true;      // list container
      }
      return true;
    });
  }

  // Scroll up first, then to the bottom, so LinkedIn's end-of-list trigger re-enters view.
  async function nudgeScroll(attempt) {
    const anchor = listAnchor();
    const targets = new Set([scrollParentOf(anchor), pageScroller()]);
    const fire = (t) => (t === pageScroller() ? window : t).dispatchEvent(new Event('scroll'));
    for (const t of targets) {
      t.scrollTop = attempt % 2 ? 0 : Math.max(0, t.scrollHeight - t.clientHeight - 1500);
      fire(t);
    }
    await sleep(250);
    for (const t of targets) { t.scrollTop = t.scrollHeight; fire(t); }
    window.scrollTo(0, pageScroller().scrollHeight);
    if (anchor) anchor.scrollIntoView({ block: 'end' });
    (anchor || document.body).dispatchEvent(new WheelEvent('wheel', { deltaY: 1500, bubbles: true, cancelable: true }));
    window.dispatchEvent(new Event('scroll'));
  }

  async function loadMore(poll) {
    const before = freshButtons().length;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (!running) return false;
      const more = findLoadMore();
      if (more) more.click();
      await nudgeScroll(attempt);
      for (let waited = 0; waited < 3000; waited += poll) {
        await sleep(poll);
        if (!running) return false;
        if (freshButtons().length > before) return true;
      }
      setStatus(`Loading more… (try ${attempt + 2}/5)`);
    }
    return false;
  }

  // ---------- main loop ----------
  async function run() {
    if (running) return;
    const modeKey = settings.mode;
    const mode = MODES[modeKey];
    const limit = settings.limits[modeKey];

    if (modeKey === 'ignore' &&
        !confirm(`Ignore up to ${limit} connection requests${settings.skipNotes ? ' (requests with a note are skipped)' : ''}?`)) return;
    if (modeKey === 'connect' &&
        !confirm(`Send up to ${limit} connection requests from this page?\n\nLinkedIn limits invitations to roughly 100–200 per week.`)) return;

    let speedKey = settings.speed;
    if (mode.minSpeed && SPEED_RANK[speedKey] < SPEED_RANK[mode.minSpeed]) speedKey = mode.minSpeed;
    const sp = SPEEDS[speedKey] || SPEEDS.turbo;

    running = true;
    handled = new WeakSet();
    stats.done = 0;
    stats.skipped = 0;
    baselineDialogs = new Set(openDialogs());
    updateUI();
    setStatus(speedKey !== settings.speed ? `Running at ${speedKey} speed (safer for invites)…` : 'Running…');

    let idle = 0;
    outer:
    while (running) {
      const batch = freshButtons();
      if (!batch.length) {
        setStatus('Loading more…');
        if (await loadMore(sp.poll)) { idle = 0; continue; }
        if (++idle >= 1) {
          setStatus(stats.done || stats.skipped
            ? `Done — ${stats.done} ${mode.verb}, ${stats.skipped} skipped.`
            : `No "${mode.label.split(' ')[0]}" buttons found on this page.`);
          break;
        }
        continue;
      }
      idle = 0;

      // Sort out notes first (accept / ignore modes).
      const all = modeButtons(document, false);
      const todo = [];
      for (const btn of batch) {
        handled.add(btn);
        if (mode.notes && settings.skipNotes) {
          const card = getCard(btn, all);
          if (cardHasNote(card)) {
            stats.skipped++;
            if (settings.highlightSkipped) {
              card.style.outline = '2px dashed #f59e0b';
              card.style.outlineOffset = '-2px';
            }
            continue;
          }
        }
        todo.push(btn);
      }
      updateUI();
      setStatus(`Working on ${todo.length} loaded item(s)…`);

      for (const btn of todo) {
        if (!running) break outer;
        if (stats.done >= limit) {
          setStatus(`Stopped: reached your limit of ${limit}.`);
          break outer;
        }
        if (!btn.isConnected) continue;

        if (modeKey === 'connect' && newDialog()) {
          // A pop-up from the previous invite is still open — deal with it first.
          if ((await handleConnectDialog()) === 'limit') {
            setStatus('LinkedIn says you hit the invitation limit — stopped.');
            break outer;
          }
        }

        if (sp.scroll) {
          btn.scrollIntoView({ block: 'center', behavior: 'smooth' });
          await sleep(400);
        }
        btn.click();

        if (modeKey === 'connect') {
          const res = await handleConnectDialog();
          if (res === 'limit') {
            setStatus('LinkedIn says you hit the invitation limit — stopped.');
            break outer;
          }
          if (res === 'skipped') { stats.skipped++; updateUI(); continue; }
          stats.done++;
          updateUI();
          if (res === 'sent-limit') {
            setStatus('LinkedIn warned about the invitation limit — stopped.');
            break outer;
          }
        } else {
          stats.done++;
          updateUI();
        }

        await sleep(rand(sp.gap[0], sp.gap[1]));
        if (modeKey !== 'connect' && newDialog()) {
          setStatus('LinkedIn opened a pop-up — paused so you can check it.');
          break outer;
        }
      }
    }

    running = false;
    updateUI();
  }

  function stop(msg = 'Stopped.') {
    running = false;
    setStatus(msg);
    updateUI();
  }

  // ---------- floating panel ----------
  let host, ui = {};

  function buildPanel() {
    host = document.createElement('div');
    host.id = 'lba-host';
    host.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    const opts = (obj) => Object.entries(obj).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join('');
    root.innerHTML = `
      <style>
        * { box-sizing: border-box; font-family: -apple-system, system-ui, "Segoe UI", Roboto, sans-serif; }
        .card { width: 280px; background: #fff; color: #1d2226; border-radius: 12px;
                box-shadow: 0 6px 24px rgba(0,0,0,.18); overflow: hidden; font-size: 13px; }
        .head { background: #0a66c2; color: #fff; padding: 10px 12px; display: flex;
                align-items: center; justify-content: space-between; cursor: pointer; }
        .head b { font-size: 14px; }
        .body { padding: 12px; }
        .min .body { display: none; }
        .stats { display: flex; gap: 8px; margin-bottom: 10px; }
        .stat { flex: 1; background: #f3f6f8; border-radius: 8px; padding: 6px; text-align: center; }
        .stat span { display: block; font-size: 18px; font-weight: 700; }
        .row { display: flex; align-items: center; justify-content: space-between; margin: 6px 0; gap: 6px; }
        select { padding: 3px 4px; border: 1px solid #c4c4c4; border-radius: 6px; font-size: 12px; max-width: 165px; }
        input[type=number] { width: 64px; padding: 3px 5px; border: 1px solid #c4c4c4; border-radius: 6px; }
        .notes-row.hide, .connect-row.hide { display: none; }
        button.main { width: 100%; padding: 9px; border: 0; border-radius: 20px; font-weight: 600;
                      font-size: 14px; cursor: pointer; margin-top: 8px; background: #0a66c2; color: #fff; }
        button.main.ignore { background: #56687a; }
        button.main.connect { background: #057642; }
        button.main.stop { background: #cc1016; }
        .hint { font-size: 11px; color: #56687a; margin-top: 4px; }
        .dbg { display: block; margin-top: 6px; font-size: 11px; color: #0a66c2; cursor: pointer; text-decoration: underline; }
        .status { margin-top: 8px; color: #56687a; font-size: 12px; min-height: 16px; }
      </style>
      <div class="card" id="card">
        <div class="head" id="head"><b>LinkedIn Bulk Actions</b><span id="toggle">–</span></div>
        <div class="body">
          <div class="row"><label>Action</label><select id="mode">${opts(MODES)}</select></div>
          <div class="stats">
            <div class="stat"><span id="done">0</span><em id="verb">accepted</em></div>
            <div class="stat"><span id="skp">0</span>skipped</div>
          </div>
          <div class="row"><label>Speed</label><select id="speed">${opts(SPEEDS)}</select></div>
          <div class="row"><label>Max per run</label><input type="number" id="limit" min="1" step="1"></div>
          <div class="row notes-row" id="notesRow1"><label for="skipNotes">Skip requests with a note</label><input type="checkbox" id="skipNotes"></div>
          <div class="row notes-row" id="notesRow2"><label for="highlightSkipped">Highlight skipped</label><input type="checkbox" id="highlightSkipped"></div>
          <div class="row connect-row" id="connectRow"><label for="autoSkipNote">Auto-click “Send without a note”</label><input type="checkbox" id="autoSkipNote"></div>
          <div class="hint" id="hint"></div>
          <button class="main" id="go">Start</button>
          <div class="status" id="status">Ready.</div>
          <a class="dbg" id="dbg">Copy debug info</a>
        </div>
      </div>`;
    const $ = (id) => root.getElementById(id);
    ui = {
      card: $('card'), done: $('done'), verb: $('verb'), skp: $('skp'), go: $('go'), status: $('status'),
      toggle: $('toggle'), hint: $('hint'), mode: $('mode'), speed: $('speed'), limit: $('limit'),
      skipNotes: $('skipNotes'), highlightSkipped: $('highlightSkipped'),
      notesRows: [$('notesRow1'), $('notesRow2')], connectRow: $('connectRow'), autoSkipNote: $('autoSkipNote')
    };

    $('head').addEventListener('click', () => {
      ui.card.classList.toggle('min');
      ui.toggle.textContent = ui.card.classList.contains('min') ? '+' : '–';
    });
    ui.go.addEventListener('click', () => (running ? stop() : run()));
    $('dbg').addEventListener('click', async () => {
      const info = debugInfo();
      try { await navigator.clipboard.writeText(info); setStatus('Debug info copied — paste it to Claude.'); }
      catch (_) { console.log('[LBA debug]', info); setStatus('Could not copy — printed to the console instead.'); }
    });

    ui.mode.addEventListener('change', () => {
      if (running) stop();
      settings.mode = ui.mode.value;
      stats.done = stats.skipped = 0;
      saveSettings(); syncInputs(); updateUI();
      setStatus('Ready.');
    });
    ui.speed.addEventListener('change', () => { settings.speed = ui.speed.value; saveSettings(); syncInputs(); });
    ui.limit.addEventListener('change', () => {
      const v = parseInt(ui.limit.value, 10);
      if (!isNaN(v) && v > 0) settings.limits[settings.mode] = v;
      saveSettings(); syncInputs();
    });
    for (const key of ['skipNotes', 'highlightSkipped', 'autoSkipNote']) {
      ui[key].addEventListener('change', () => { settings[key] = ui[key].checked; saveSettings(); });
    }

    document.documentElement.appendChild(host);
    syncInputs();
    updateUI();
  }

  function syncInputs() {
    if (!ui.mode) return;
    if (!MODES[settings.mode]) settings.mode = DEFAULTS.mode;
    if (!SPEEDS[settings.speed]) settings.speed = DEFAULTS.speed;
    const mode = MODES[settings.mode];
    ui.mode.value = settings.mode;
    ui.speed.value = settings.speed;
    ui.limit.value = settings.limits[settings.mode];
    ui.skipNotes.checked = settings.skipNotes;
    ui.highlightSkipped.checked = settings.highlightSkipped;
    ui.notesRows.forEach((r) => r.classList.toggle('hide', !mode.notes));
    ui.autoSkipNote.checked = settings.autoSkipNote;
    ui.connectRow.classList.toggle('hide', settings.mode !== 'connect');
    ui.hint.textContent = settings.mode === 'connect'
      ? 'Use on My Network or a People search. The “Add a note?” pop-up is closed automatically, also when you click Connect yourself. Never faster than "Fast"; LinkedIn allows ~100–200 invites/week.'
      : settings.mode === 'ignore' ? 'Open your received invitations page.' : '';
  }

  function updateUI() {
    if (!ui.go) return;
    const mode = MODES[settings.mode] || MODES.accept;
    ui.done.textContent = stats.done;
    ui.skp.textContent = stats.skipped;
    ui.verb.textContent = mode.verb;
    ui.go.textContent = running ? 'Stop' : `Start — ${mode.label}`;
    ui.go.className = 'main' + (running ? ' stop' : settings.mode === 'accept' ? '' : ' ' + settings.mode);
    ui.mode.disabled = running;
  }

  function setStatus(msg) { if (ui.status) ui.status.textContent = msg; }

  function debugInfo() {
    const anchor = listAnchor();
    const sp = scrollParentOf(anchor);
    const desc = (el) => el ? `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${[...(el.classList || [])].slice(0, 3).join('.')}` : null;
    const more = findLoadMore();
    const first = modeButtons()[0];
    return JSON.stringify({
      url: location.href, mode: settings.mode,
      buttonsVisible: modeButtons().length, buttonsFresh: freshButtons().length,
      sampleButton: first ? { text: textOf(first), label: labelOf(first), tag: first.tagName } : null,
      scrollContainer: desc(sp), scrollTop: sp.scrollTop, scrollHeight: sp.scrollHeight, clientHeight: sp.clientHeight,
      loadMoreButton: more ? (textOf(more) || labelOf(more)) : null,
      openDialogs: openDialogs(true).map((d) => textOf(d).slice(0, 80)),
      shadowRoots: shadowRoots(true).map((r) => r.host.id || r.host.tagName.toLowerCase()),
      sendWithoutNoteFound: !!findSendWithoutNote(true),
      stats
    }, null, 2);
  }

  // ---------- show panel on My Network and search pages ----------
  const onSupportedPage = () => /^\/(mynetwork|search\/results)(\/|$)/.test(location.pathname);

  function checkRoute() {
    if (onSupportedPage()) {
      if (!host) buildPanel();
      host.style.display = '';
    } else if (host) {
      if (running) stop('Stopped: you left the page.');
      host.style.display = 'none';
    }
  }

  checkRoute();
  setInterval(checkRoute, 1000); // LinkedIn is a single-page app

  window.__lba = { run, stop, cardHasNote, getCard, modeButtons, findLoadMore, debugInfo, settings: () => settings };
})();
