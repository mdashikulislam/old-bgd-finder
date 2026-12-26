(() => {
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  // Saved settings (folders, tab, theme, options) live in the server's SQLite database.
  // /boot.js (loaded before this file) hands over the saved values, so reads stay
  // instant; changes are sent back to the server in small batches.
  const BOOT = window.__BOOT__ || { settings: {}, slotDates: { dates: [], source: 'none' } };
  const SETTINGS_SAVE_DELAY_MS = 300;
  const settings = { ...BOOT.settings };
  let unsavedSettings = {};
  let settingsTimer = null;
  async function saveSettings() {
    const body = unsavedSettings;
    unsavedSettings = {};
    if (!Object.keys(body).length) return;
    try {
      const res = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Server error (${res.status})`);
    } catch (err) {
      unsavedSettings = { ...body, ...unsavedSettings }; // try again with the next change
      toast(`Could not save settings: ${err.message}`, 'error');
    }
  }
  const store = {
    get: (k, d) => (Object.hasOwn(settings, k) ? settings[k] : d),
    set(k, v) {
      settings[k] = v;
      unsavedSettings[k] = v;
      clearTimeout(settingsTimer);
      settingsTimer = setTimeout(saveSettings, SETTINGS_SAVE_DELAY_MS);
    },
    /** Saves one value at once; throws the server's message if it is refused. */
    async save(k, v) {
      const res = await fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ [k]: v }) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Server error (${res.status})`);
      settings[k] = v;
    },
  };
  // Make Primary adds this mark before the file extension; files whose name contains it are "Primary".
  const DEFAULT_PRIMARY_MARK = '--pp';
  const PRIMARY_MARK_MAX_LENGTH = 20;
  const primaryMark = () => store.get('primaryMark', '') || DEFAULT_PRIMARY_MARK;
  const isPrimaryName = (name) => String(name || '').toLowerCase().includes(primaryMark().toLowerCase());
  const primaryTitle = () => esc(`File name contains ${primaryMark()}`);
  /** Why a primary mark cannot be used, or '' when it is fine (same rule as the server). */
  function primaryMarkProblem(mark) {
    if (mark.length > PRIMARY_MARK_MAX_LENGTH) return `Use at most ${PRIMARY_MARK_MAX_LENGTH} characters.`;
    if (/[\\/:*?"<>|\x00-\x1f]/.test(mark)) return 'File names cannot contain \\ / : * ? " < > |';
    if (/^\.+$/.test(mark)) return 'Use something other than only dots.';
    return '';
  }
  // Don't lose a change made just before the page closes.
  addEventListener('pagehide', () => {
    if (Object.keys(unsavedSettings).length) navigator.sendBeacon('/api/settings', new Blob([JSON.stringify(unsavedSettings)], { type: 'application/json' }));
  });
  // One-time move: settings saved in this browser before the database existed.
  const LEGACY_SETTING_KEYS = ['theme', 'mode', 'rules', 'newPath', 'oldPath', 'searchPath', 'searchField', 'analyzePath', 'dupPath', 'dupField'];
  if (!Object.keys(settings).length) {
    for (const k of LEGACY_SETTING_KEYS) {
      try {
        const raw = localStorage.getItem(k);
        if (raw !== null) store.set(k, JSON.parse(raw));
      } catch { /* unreadable old value: skip it */ }
    }
  }
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const ICONS = {
    pdf: '<svg class="pdf" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 14h6M9 17h4"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    external: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    arrowDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M6 13l6 6 6-6"/></svg>',
    sync: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><path d="M21 3v5h-5"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5L20 7"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/></svg>',
    files: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 10v6M9 13h6"/></svg>',
    archive: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="5" rx="1.5"/><path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9M10 13h4"/></svg>',
    users: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 4a4 4 0 0 1 0 8M22 21a7 7 0 0 0-4-6.3"/></svg>',
    edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
    calendar: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  };

  const state = {
    rules: [],
    enabledRules: store.get('rules', ['passport']),
    data: null,
    tab: 'matched',
    query: '',
    shown: 0,
    filtered: [],
    es: null,
    platform: '',
  };
  // Results drawn at once in every list; "Show more" only appears beyond this.
  // Kept finite so a whole-archive scan (thousands of cards) can't freeze the page.
  const PAGE = 1000;

  // ---------- theme ----------
  const theme = store.get('theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  document.documentElement.dataset.theme = theme;
  $('#themeBtn').onclick = () => {
    const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    store.set('theme', t);
  };

  /** Tooltips on the Primary filter tabs name the current mark. */
  function updatePrimaryTabTitles() {
    $('#comparePrimaryTab').title = `Cards with a ${primaryMark()} file (new or old)`;
    $('#analyzePrimaryTab').title = `Files whose name contains ${primaryMark()}`;
  }
  updatePrimaryTabTitles();

  // Header gear button: settings popup (the primary file mark).
  $('#settingsBtn').onclick = async () => {
    const saved = await openDialog({
      title: 'Settings',
      message: 'Make Primary adds this mark to the end of the file name, before .pdf. Files whose name contains it get the Primary badge.',
      input: { label: 'Primary file mark', value: primaryMark() },
      note: `Example: Rahim.pdf becomes Rahim${primaryMark()}.pdf. Files marked with an earlier mark stop showing as Primary.`,
      confirmText: 'Save',
      icon: ICONS.edit,
      extra: window.IvacUpdates?.settingsSection(), // version, updates and Quit (updates.js)
      onSubmit: async (mark) => {
        const problem = primaryMarkProblem(mark);
        if (problem) throw new Error(problem);
        await store.save('primaryMark', mark);
        return mark;
      },
    });
    if (!saved) return;
    updatePrimaryTabTitles();
    refreshRegistrationViews(); // redraw the Primary badges and counts with the new mark
    toast(`Primary file mark set to ${saved}.`, 'success');
  };

  // Header trash button: forgets every saved folder path (Match by, theme and the rest stay).
  const PATH_SETTINGS = ['newPath', 'oldPath', 'searchPath', 'analyzePath', 'dupPath'];
  $('#clearPathsBtn').onclick = async () => {
    const ok = await confirmDialog({
      title: 'Clear saved folder paths?',
      message: 'The folder boxes in Compare, Search, Analyzer and Duplicate Finder are emptied. Your PDFs are not touched.',
      confirmText: 'Clear paths',
      tone: 'danger',
    });
    if (!ok) return;
    for (const key of PATH_SETTINGS) {
      store.set(key, '');
      $(`#${key}`).value = '';
    }
    await saveSettings(); // save now rather than after the usual delay
    toast('Saved folder paths cleared.', 'success');
  };

  // ---------- toasts ----------
  // Requests refused because an update is required (HTTP 426): the update screen
  // (updates.js) already says so, so these errors are not shown again.
  const UPDATE_REQUIRED_ERROR = /Update required|\(426\)/;
  function toast(msg, type = 'info', ms = 3800) {
    if (type === 'error' && UPDATE_REQUIRED_ERROR.test(msg)) return;
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.innerHTML = `<div>${esc(msg)}</div>`;
    $('#toasts').append(el);
    setTimeout(() => { el.style.transition = 'opacity .3s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 300); }, ms);
  }

  // ---------- dialogs (replace the browser's confirm()/prompt()) ----------
  /**
   * Styled dialog. Without `input` it is a yes/no question and resolves true/false.
   * With `input` it shows a text box and resolves the result of `onSubmit(value)`
   * (or the value itself), or null when cancelled. If `onSubmit` throws, its
   * message is shown in the dialog and the dialog stays open.
   * Esc, Cancel or a click outside cancels; Enter confirms.
   * `change` shows a before → after card pair instead of a plain details list.
   * @param {{ title: string, message?: string, details?: [string, string][], note?: string,
   *           confirmText?: string, cancelText?: string, tone?: 'primary'|'danger'|'amber', icon?: string,
   *           change?: { before: ChangeSide, after: ChangeSide },
   *           input?: { label: string, value?: string, inputmode?: string },
   *           onSubmit?: (value: string) => Promise<unknown> }} opts
   * @typedef {{ label: string, value: string, file?: string }} ChangeSide
   */
  function openDialog({ title, message = '', details = [], note = '', confirmText = 'OK', cancelText = 'Cancel', tone = 'primary', icon = ICONS.warn, change = null, input = null, onSubmit = null, extra = null }) {
    return new Promise((resolve) => {
      const lastFocus = document.activeElement;
      const el = document.createElement('div');
      el.className = `modal confirm-modal${input ? ' has-input' : ''}`;
      el.setAttribute('role', input ? 'dialog' : 'alertdialog');
      el.setAttribute('aria-modal', 'true');
      el.setAttribute('aria-labelledby', 'dialogTitle');
      const field = input ? `
              <label class="dialog-field">
                <span>${esc(input.label)}</span>
                <input type="text" value="${esc(input.value || '')}" spellcheck="false" autocomplete="off" ${input.inputmode ? `inputmode="${esc(input.inputmode)}"` : ''}>
              </label>
              <div class="dialog-error" role="alert" hidden></div>` : '';
      el.innerHTML = `
        <form class="modal-card confirm-card" novalidate>
          <div class="confirm-body">
            <div class="confirm-icon ${{ danger: 'tone-red', amber: 'tone-amber' }[tone] || 'tone-primary'}">${icon}</div>
            <div class="confirm-text">
              <h3 id="dialogTitle">${esc(title)}</h3>
              ${message ? `<p>${esc(message)}</p>` : ''}
              ${details.length ? `<dl class="confirm-details">${details.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
              ${change ? changeHtml(change) : ''}
              ${field}
              ${note ? `<p class="confirm-note">${esc(note)}</p>` : ''}
            </div>
          </div>
          <div class="confirm-foot">
            <button type="button" class="btn btn-ghost" data-answer="no">${esc(cancelText)}</button>
            <button type="submit" class="btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}" data-answer="yes">${esc(confirmText)}</button>
          </div>
        </form>`;

      if (extra) el.querySelector('.confirm-text').append(extra); // e.g. the Updates section of Settings
      const form = el.querySelector('form');
      const textBox = el.querySelector('.dialog-field input');
      const errorBox = el.querySelector('.dialog-error');
      const yesBtn = el.querySelector('[data-answer="yes"]');
      let busy = false;

      const finish = (answer) => {
        document.removeEventListener('keydown', onKey, true);
        el.remove();
        lastFocus?.focus?.();
        resolve(answer);
      };
      const cancel = () => !busy && finish(input ? null : false);
      const onKey = (e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // don't let the global Esc handler close other modals
        cancel();
      };
      const showError = (msg) => {
        errorBox.textContent = msg;
        errorBox.hidden = false;
        textBox.focus();
      };

      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (busy) return;
        if (!input) return finish(true);
        const value = textBox.value.trim();
        if (!value) return showError(`${input.label} cannot be empty.`);
        if (!onSubmit) return finish(value);
        busy = true;
        yesBtn.disabled = true;
        yesBtn.textContent = 'Saving…';
        try {
          finish(await onSubmit(value));
        } catch (err) {
          busy = false;
          yesBtn.disabled = false;
          yesBtn.textContent = confirmText;
          showError(err.message);
        }
      });
      el.addEventListener('click', (e) => {
        if (e.target === el || e.target.closest('[data-answer="no"]')) cancel();
      });
      document.addEventListener('keydown', onKey, true);
      document.body.append(el);
      if (textBox) { textBox.focus(); textBox.select(); } else yesBtn.focus();
    });
  }

  /** Before → after cards for a dialog: the current value struck out, the new one highlighted. */
  function changeHtml({ before, after }) {
    const side = (cls, s) => `
      <div class="change-card ${cls}">
        <div class="change-label">${esc(s.label)}</div>
        <div class="change-value">${s.value ? esc(s.value) : '<span class="change-blank">(blank)</span>'}</div>
        ${s.file ? `<div class="change-file">${ICONS.pdf}<span>${esc(s.file)}</span></div>` : ''}
      </div>`;
    return `
      <div class="dialog-change">
        ${side('before', before)}
        <div class="change-arrow" aria-hidden="true">${ICONS.arrowDown}</div>
        ${side('after', after)}
      </div>`;
  }

  /** Styled yes/no question. Resolves true on confirm, false otherwise. */
  const confirmDialog = (opts) => openDialog({ ...opts, input: null, onSubmit: null });

  // ---------- setup ----------
  // Slot dates decide registration validity; fetch them fresh on every load (see loadSlotDates).
  setTimeout(() => { renderSlotChip(); loadSlotDates(); }, 0);
  $('#newPath').value = store.get('newPath', '');
  $('#oldPath').value = store.get('oldPath', '');
  ['newPath', 'oldPath'].forEach((id) => $('#' + id).addEventListener('change', (e) => store.set(id, e.target.value.trim())));
  $('#swapBtn').onclick = () => {
    const a = $('#newPath').value;
    $('#newPath').value = $('#oldPath').value;
    $('#oldPath').value = a;
    store.set('newPath', $('#newPath').value);
    store.set('oldPath', $('#oldPath').value);
  };

  fetch('/api/info').then((r) => r.json()).then((info) => {
    state.platform = info.platform;
    state.rules = info.rules;
    state.searchFields = info.searchFields;
    state.dupFields = info.dupFields;
    state.dupKeyLabels = info.dupKeyLabels;
    if (!state.dupFields.some((f) => f.key === state.dupField)) {
      state.dupField = 'any';
      store.set('dupField', state.dupField);
    }
    renderDupChips();
    if (!state.enabledRules.some((k) => state.rules.some((r) => r.key === k))) {
      state.enabledRules = ['passport'];
      store.set('rules', state.enabledRules);
    }
    if (!state.searchFields.some((f) => f.key === state.searchField)) {
      state.searchField = 'passport';
      store.set('searchField', state.searchField);
    }
    renderRuleChips();
    renderFieldChips();
  });

  function renderRuleChips() {
    $('#ruleChips').innerHTML = state.rules.map((r) => `
      <button class="chip ${state.enabledRules.includes(r.key) ? 'on' : ''}" data-rule="${r.key}" title="Confidence ${r.score}%">
        <span class="dot"></span>${esc(r.label)}
      </button>`).join('');
  }
  $('#ruleChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.enabledRules = [chip.dataset.rule];
    store.set('rules', state.enabledRules);
    renderRuleChips();
  });

  // ---------- folder picking ----------
  let browserTarget = null;
  $$('[data-browse]').forEach((btn) => {
    btn.onclick = async () => {
      const target = btn.dataset.browse;
      const title = { newPath: 'Select the NEW files folder', oldPath: 'Select the OLD files folder', searchPath: 'Select a folder to search', analyzePath: 'Select a folder to analyze', dupPath: 'Select a folder to check for duplicates' }[target];
      btn.disabled = true;
      const label = btn.textContent;
      btn.textContent = 'Opening…';
      try {
        const res = await fetch('/api/pick-folder', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title }),
        }).then((r) => r.json());
        if (res.path) setPath(target, res.path);
        else if (res.unsupported) openBrowser(target);
      } catch {
        openBrowser(target);
      } finally {
        btn.disabled = false;
        btn.textContent = label;
      }
    };
  });

  function setPath(target, p) {
    $('#' + target).value = p;
    store.set(target, p);
  }

  async function openBrowser(target) {
    browserTarget = target;
    $('#browserModal').classList.remove('hidden');
    await loadDir($('#' + target).value || '');
  }

  async function loadDir(p, drives = false) {
    const qs = new URLSearchParams({ path: p });
    if (drives) qs.set('drives', '1');
    const res = await fetch('/api/browse?' + qs).then((r) => r.json());
    if (res.error) return toast(res.error, 'error');
    $('#browserPathInput').value = res.path;
    $('#browserPathInput').placeholder = res.label || '';
    // parent === '' means "go to the drive list" (Windows); null means top of the tree.
    const hasParent = res.parent !== null && res.parent !== undefined;
    $('#browserUp').disabled = !hasParent;
    $('#browserUp').onclick = () => hasParent && loadDir(res.parent, res.parent === '');
    $('#browserInfo').textContent = res.path === '' ? `${res.dirs.length} drives` : `${res.dirs.length} folders · ${res.pdfCount} PDFs here`;
    $('#browserList').innerHTML = res.dirs.length
      ? res.dirs.map((d) => `<button class="dir-item" data-path="${esc(d.path)}">${ICONS.folder}<span>${esc(d.name)}</span></button>`).join('')
      : '<div class="list-empty">No sub-folders</div>';
    $$('.dir-item', $('#browserList')).forEach((el) => {
      el.onclick = () => loadDir(el.dataset.path);
    });
  }
  $('#browserPathInput').addEventListener('keydown', (e) => e.key === 'Enter' && loadDir(e.target.value));
  $('#browserSelect').onclick = () => {
    if (!$('#browserPathInput').value) return toast('Choose a drive or folder first.', 'error');
    setPath(browserTarget, $('#browserPathInput').value);
    closeModals();
  };

  function closeModals() {
    $$('.modal').forEach((m) => m.classList.add('hidden'));
    $('#viewerFrame').src = 'about:blank';
  }
  $$('[data-close]').forEach((b) => (b.onclick = closeModals));
  $$('.modal').forEach((m) => m.addEventListener('click', (e) => e.target === m && closeModals()));
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModals());

  // ---------- compare ----------
  $('#compareBtn').onclick = startCompare;
  $('#cancelBtn').onclick = () => {
    state.es?.close();
    state.es = null;
    setRunning(false);
    toast('Scan cancelled.');
  };

  function setRunning(on, mode = state.mode) {
    $('#compareBtn').disabled = on;
    $('#searchBtn').disabled = on;
    $('#analyzeBtn').disabled = on;
    $('#dupBtn').disabled = on;
    if (on) $(`.progress-slot[data-for="${mode}"]`).append($('#progressCard'));
    $('#progressCard').classList.toggle('hidden', !on);
    if (on) {
      $('#barFill').style.width = '0%';
      $('#progressCount').textContent = '';
      $('#progressCurrent').textContent = '';
      $('#progressPhase').textContent = 'Starting…';
    }
  }

  function startCompare() {
    const newPath = $('#newPath').value.trim();
    const oldPath = $('#oldPath').value.trim();
    if (!newPath || !oldPath) return toast('Please choose both the NEW and OLD folders.', 'error');
    store.set('newPath', newPath);
    store.set('oldPath', oldPath);

    setRunning(true);
    $('#emptyState').classList.add('hidden');
    const qs = new URLSearchParams({ newPath, oldPath, rules: state.enabledRules.join(',') });
    const es = new EventSource('/api/compare?' + qs);
    state.es = es;

    es.addEventListener('phase', (e) => { $('#progressPhase').textContent = JSON.parse(e.data).label; });
    es.addEventListener('discovered', (e) => {
      const d = JSON.parse(e.data);
      $('#progressCurrent').textContent = `Found ${d.newCount.toLocaleString()} new and ${d.oldCount.toLocaleString()} old PDFs`;
    });
    es.addEventListener('progress', (e) => {
      const d = JSON.parse(e.data);
      $('#barFill').style.width = ((d.done / d.total) * 100).toFixed(1) + '%';
      $('#progressCount').textContent = `${d.done.toLocaleString()} / ${d.total.toLocaleString()}`;
      $('#progressCurrent').textContent = d.current;
    });
    es.addEventListener('done', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      state.data = JSON.parse(e.data);
      const m = state.data.stats.matched;
      toast(m ? `Found ${m} applicant${m > 1 ? 's' : ''} in the old archive.` : 'No matches found in the old archive.', m ? 'success' : 'info');
      state.tab = m ? 'matched' : 'all';
      renderResults();
    });
    es.addEventListener('fail', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      toast(JSON.parse(e.data).message, 'error', 6000);
      if (!state.data) $('#emptyState').classList.remove('hidden');
    });
    es.onerror = () => {
      if (!state.es) return;
      es.close();
      state.es = null;
      setRunning(false);
      toast('Lost connection to the server. Is it still running?', 'error', 6000);
    };
  }

  // ---------- results ----------
  function renderStats() {
    const s = state.data.stats;
    const items = [
      ['New files scanned', s.newCount, 'files', 'tone-green'],
      ['Old files scanned', s.oldCount, 'archive', 'tone-amber'],
      ['Applicants found in old', s.matched, 'users', 'tone-primary'],
      ['Unreadable PDFs', s.errors, 'warn', 'tone-red'],
      ['Scan time', fmtMs(s.ms), 'clock', 'tone-sky'],
    ];
    $('#stats').innerHTML = items.map(([label, v, icon, tone]) => `
      <div class="card stat">
        <div class="stat-icon ${tone}">${ICONS[icon]}</div>
        <div><div class="stat-value">${typeof v === 'number' ? v.toLocaleString() : v}</div><div class="stat-label">${label}</div></div>
      </div>`).join('');
  }

  const fmtMs = (ms) => (ms < 1000 ? `${ms}ms` : ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);

  function renderResults() {
    $('#resultsSection').classList.remove('hidden');
    renderStats();
    const { results, errors } = state.data;
    $('#countMatched').textContent = results.filter((r) => r.matches.length).length;
    $('#countUnmatched').textContent = results.filter((r) => !r.matches.length).length;
    $('#countPrimary').textContent = results.filter(isPrimaryResult).length;
    $('#countErrors').textContent = errors.length;
    $('#countAll').textContent = results.length;
    $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === state.tab));
    applyFilter();
  }

  /** A result shows a "Primary" badge: its new file or one of its old matches has the primary mark in its name. */
  const isPrimaryResult = (r) => [r.record, ...r.matches.map((m) => m.record)].some((rec) => isPrimaryName(rec.name));

  function searchable(r) {
    const parts = [r.record.path];
    const add = (d) => d && parts.push(d.fullName, d.passportNo, d.nid, d.dob, d.fatherName, d.motherName, d.applicationId, d.mobile);
    add(r.record.data);
    r.matches?.forEach((m) => { parts.push(m.record.path); add(m.record.data); });
    return parts.filter(Boolean).join(' ').toLowerCase();
  }

  function applyFilter() {
    const q = state.query.toLowerCase().trim();
    let list;
    if (state.tab === 'errors') {
      list = state.data.errors.filter((e) => !q || e.path.toLowerCase().includes(q));
    } else {
      const inTab = {
        all: () => true,
        matched: (r) => r.matches.length > 0,
        unmatched: (r) => !r.matches.length,
        primary: isPrimaryResult,
      }[state.tab] || (() => true);
      list = state.data.results.filter(inTab);
      if (q) list = list.filter((r) => searchable(r).includes(q));
    }
    state.filtered = list;
    state.shown = 0;
    $('#resultsList').innerHTML = '';
    showMore();
  }

  function showMore() {
    const slice = state.filtered.slice(state.shown, state.shown + PAGE);
    const html = state.tab === 'errors' ? slice.map(errorHtml).join('') : slice.map(resultHtml).join('');
    if (!state.filtered.length) {
      $('#resultsList').innerHTML = `<div class="card list-empty">${state.query ? 'Nothing matches your search.' : 'Nothing to show here.'}</div>`;
    } else {
      $('#resultsList').insertAdjacentHTML('beforeend', html);
    }
    state.shown += slice.length;
    const rest = state.filtered.length - state.shown;
    $('#loadMoreBtn').classList.toggle('hidden', rest <= 0);
    $('#loadMoreBtn').textContent = `Show ${Math.min(rest, PAGE)} more (${rest} remaining)`;
  }
  $('#loadMoreBtn').onclick = showMore;

  $('#tabs').addEventListener('click', (e) => {
    const t = e.target.closest('.tab');
    if (!t || !state.data) return;
    state.tab = t.dataset.tab;
    $$('.tab').forEach((x) => x.classList.toggle('active', x === t));
    applyFilter();
  });
  let searchTimer;
  $('#searchInput').addEventListener('input', (e) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.query = e.target.value; state.data && applyFilter(); }, 150);
  });

  const PALETTE = [['#6366f1', '#8b5cf6'], ['#0ea5e9', '#6366f1'], ['#10b981', '#0ea5e9'], ['#f59e0b', '#ef4444'], ['#ec4899', '#8b5cf6'], ['#14b8a6', '#22c55e']];
  function avatar(name) {
    const n = (name || '?').trim();
    const initials = n.split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
    let h = 0;
    for (const c of n) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    const [a, b] = PALETTE[h % PALETTE.length];
    return `<div class="avatar" style="background:linear-gradient(135deg,${a},${b})">${esc(initials)}</div>`;
  }

  function fileRow(rec) {
    const p = esc(rec.path);
    const win = state.platform === 'win32';
    const parts = String(rec.folder || '').split(/[\\/]+/).filter(Boolean);
    const root = !win && String(rec.folder || '').startsWith('/') ? '/' : '';
    const crumbs = parts.map((seg, i) => `<span class="crumb ${i === parts.length - 1 ? 'last' : ''}">${esc(seg)}</span>`)
      .join('<span class="crumb-sep">›</span>');
    return `
      <div class="file-row" title="${p}">
        <div class="file-head">
          ${ICONS.pdf}
          <div class="file-name">${esc(rec.name)}${isPrimaryName(rec.name) ? ` <span class="file-primary" title="${primaryTitle()}">Primary</span>` : ''}</div>
          <div class="file-actions">
            <button class="mini-btn" data-act="view" data-path="${p}" title="Preview PDF">${ICONS.eye}</button>
            <button class="mini-btn" data-act="reveal" data-path="${p}" title="Show in folder">${ICONS.folder}</button>
            <button class="mini-btn" data-act="copy" data-path="${p}" title="Copy full path">${ICONS.copy}</button>
          </div>
        </div>
        <div class="file-crumbs" aria-label="Folder path">${root ? '<span class="crumb root">/</span>' : ''}${crumbs}</div>
      </div>`;
  }

  // Detail tiles shown on both sides of a Compare result: the "Match by" fields plus a few extras.
  // `cmp` is the matcher's same/diff label, `rule` the Match-by rule it belongs to,
  // `edit` how the value is changed in the PDF: 'text' (popup), 'date' (calendar) or none;
  // `sync` offers copying the old file's value into the new application when they differ.
  const PERSON_FIELDS = [
    { label: 'Given Name', key: 'givenName', cmp: 'Given Name', rule: 'givenName', edit: 'text' },
    { label: 'Surname', key: 'surname', cmp: 'Surname', rule: 'surname', edit: 'text' },
    { label: 'Passport', key: 'passportNo', cmp: 'Passport', rule: 'passport', mono: true, edit: 'text' },
    { label: 'NID / BRN', key: 'nid', cmp: 'NID', rule: 'nid', mono: true, edit: 'text', inputmode: 'numeric' },
    { label: 'Date of Birth', key: 'dob', cmp: 'DOB', mono: true, edit: 'date' },
    { label: 'App. ID', key: 'applicationId', mono: true }, // not editable: the barcode encodes it
    { label: 'Phone', key: 'phone', cmp: 'Phone', rule: 'phone', mono: true, edit: 'text', inputmode: 'tel', sync: true },
    { label: 'Email', key: 'email', cmp: 'Email', rule: 'email', mono: true, edit: 'text', inputmode: 'email', sync: true },
    { label: 'Web Registration Date', key: 'registrationDate', mono: true, regdate: true },
    // No `cmp`: a new trip has a new date, so a difference is not a warning.
    { label: 'Date of Journey', key: 'journeyDate', mono: true, edit: 'date', journey: true },
  ];
  const fieldDef = (key) => PERSON_FIELDS.find((f) => f.key === key);

  /** 'reason' (matched on this field) | 'same' | 'diff' | '' for one tile of an old-archive match. */
  function tileState(f, m) {
    if (!m || !f.cmp) return '';
    if (m.diff.includes(f.cmp)) return 'diff';
    if (!m.same.includes(f.cmp)) return '';
    return m.reasons.includes(f.rule) ? 'reason' : 'same';
  }
  const TILE_TITLES = { reason: 'Matched on this field', same: 'Same as the new file', diff: 'Differs from the new file' };

  /** Short status line under a registration date; the full sentence is its tooltip (regTitle). */
  function registrationNote(st) {
    const over = st.age - REG_VALID_DAYS;
    if (st.status === 'ok') return `Valid · ${plural(st.left, 'day')} left`;
    if (st.status === 'expiring') return `${plural(st.left, 'day')} left`;
    // Not valid on the slot day: say when it ran out (or runs out), counted from today.
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const sinceExpiry = over - Math.round((st.ref.date - today) / DAY_MS);
    if (sinceExpiry > 0) return `Expired ${plural(sinceExpiry, 'day')} ago`;
    if (sinceExpiry === 0) return 'Expired today';
    return sinceExpiry === -1 ? 'Expires tomorrow' : `Expires in ${plural(-sinceExpiry, 'day')}`;
  }

  /**
   * What the date boxes add to their value: { className, note, title }.
   * A registration date shows its validity; a journey date turns red when it is
   * before the next slot (the trip would start before the visa appointment).
   */
  function dateHint(f, v) {
    if (f.regdate) {
      const st = registrationStatus(v);
      return st && { className: st.status === 'ok' ? 'valid' : st.status, note: registrationNote(st), title: regTitle(st) };
    }
    const early = f.journey ? daysBeforeSlot(v) : 0;
    if (early <= 0) return null;
    const { slot, label } = checkDate();
    return slot
      ? { className: 'expired', note: `${plural(early, 'day')} before next slot`, title: `The journey date is before the ${label} slot` }
      : { className: 'expired', note: `Passed ${plural(early, 'day')} ago`, title: 'The journey date has passed' };
  }

  /** The edit control for a tile: a calendar for dates, a pencil for text, nothing for read-only fields. */
  function tileEditButton(f, v, editPath) {
    if (!editPath) return '';
    const p = esc(editPath);
    if (f.regdate) {
      return `<button class="kv-btn" data-act="pick-date" title="Change this date in the PDF" aria-label="Change web registration date">${ICONS.calendar}</button>
            <input type="date" class="regdate-input" data-path="${p}" value="${toIsoDate(v)}" tabindex="-1" aria-label="New web registration date">`;
    }
    if (f.edit === 'date') {
      return `<button class="kv-btn" data-act="pick-date" title="Change ${esc(f.label)} in the PDF" aria-label="Change ${esc(f.label)}">${ICONS.calendar}</button>
            <input type="date" class="field-date-input" data-path="${p}" data-field="${f.key}" value="${toIsoDate(v)}" tabindex="-1" aria-label="New ${esc(f.label)}">`;
    }
    if (f.edit === 'text') {
      return `<button class="kv-btn" data-act="edit-value" data-path="${p}" data-field="${f.key}" title="Edit ${esc(f.label)} in the PDF" aria-label="Edit ${esc(f.label)}">${ICONS.edit}</button>`;
    }
    return '';
  }

  /**
   * Sync button for a new-application tile: shown only for `sync` fields when the
   * best old match has a value that is missing or different here. `syncFrom` is
   * that match ({ record, diff }).
   */
  function syncButton(f, v, editPath, syncFrom) {
    if (!f.sync || !editPath || !syncFrom) return '';
    const oldValue = syncFrom.record.data?.[f.key];
    if (!oldValue || (v && !syncFrom.diff.includes(f.cmp))) return '';
    return `<button class="kv-btn" data-act="sync-value" data-path="${esc(editPath)}" data-field="${f.key}" data-value="${esc(oldValue)}" data-from="${esc(syncFrom.record.name)}" title="Copy ${esc(f.label)} from the old file: ${esc(oldValue)}" aria-label="Copy ${esc(f.label)} from the old file">${ICONS.sync}</button>`;
  }

  // Search-only boxes: shown when a search matched a field that has no regular box.
  const SEARCH_EXTRA_FIELDS = [
    { label: 'Mobile', key: 'mobile', mono: true },
    { label: "Father's name", key: 'fatherName' },
    { label: "Mother's name", key: 'motherName' },
  ];

  /**
   * Grid of label/value tiles, with copy / edit (and sync) buttons.
   * @param {object} d  the record's data
   * @param {{ match?: object, editPath?: string, syncFrom?: object, search?: { hits: Set<string>, queries: string[] } }} [opts]
   *   match: old-archive match, to mark values matched-on / same / different;
   *   editPath: the file the tiles belong to (turns on editing);
   *   syncFrom: best old match, for the Phone / Email sync buttons;
   *   search: fields a search hit, to highlight them.
   */
  function fieldsHtml(d, { match = null, editPath = null, syncFrom = null, search = null } = {}) {
    const extras = search ? SEARCH_EXTRA_FIELDS.filter((f) => d[f.key] && search.hits.has(f.key)) : [];
    const tiles = [...PERSON_FIELDS, ...extras].map((f) => {
      const v = d[f.key];
      const m = match;
      const state = tileState(f, m);
      const hit = !!search && search.hits.has(f.key) && !!v;
      const hint = dateHint(f, v);
      const icon = state === 'diff' ? ICONS.x : state ? ICONS.check : '';
      const title = state ? ` title="${TILE_TITLES[state]}"` : '';
      // Long emails wrap after the "@" rather than mid-word; search hits get the matched text marked.
      const shown = !v ? '—' : hit ? highlight(v, search.queries) : f.key === 'email' ? esc(v).replace('@', '@<wbr>') : esc(v);
      const copyBtn = v ? `<button class="kv-btn" data-act="copy-value" data-value="${esc(v)}" title="Copy ${esc(f.label)}" aria-label="Copy ${esc(f.label)}">${ICONS.copy}</button>` : '';
      const editBtn = v || f.edit || (f.regdate && editPath) ? tileEditButton(f, v, editPath) : '';
      const syncBtn = syncButton(f, v, editPath, syncFrom);
      const actions = copyBtn || syncBtn || editBtn ? `<div class="kv-actions">${copyBtn}${syncBtn}${editBtn}</div>` : '';
      return `
        <div class="kv ${v ? '' : 'no-value'} ${state} ${hint?.className || ''} ${hit ? 'hit' : ''}"${title}>
          <div class="kv-head"><div class="kv-label">${icon}${f.label}</div>${actions}</div>
          <div class="kv-value ${f.mono ? 'mono' : ''}">${shown}</div>${hint ? `<div class="kv-note" title="${hint.title}">${hint.note}</div>` : ''}
        </div>`;
    }).join('');
    return `<div class="kv-grid">${tiles}</div>`;
  }

  const primaryBadge = (fileName) => (isPrimaryName(fileName)
    ? `<span class="side-tag card-badge primary-badge" title="${primaryTitle()}">Primary</span>`
    : '');

  /** Shown instead of the Primary badge when an old match is primary but the new application is not yet. */
  const makePrimaryButton = (rec) => `<button class="side-tag card-badge make-primary-btn" data-act="make-primary" data-path="${esc(rec.path)}" title="${esc(`Rename the file to add ${primaryMark()}`)}">Make Primary</button>`;

  function resultHtml(r) {
    const d = r.record.data || {};
    const has = r.matches.length > 0;
    const oldIsPrimary = r.matches.some((m) => isPrimaryName(m.record.name));
    // Same grey panel + white card as the old-archive side, so both halves read alike.
    const person = `
      <div class="matches new-side">
        <div class="match">
          <div class="match-top">
            ${avatar(d.fullName)}
            <div class="match-info">
              <div class="match-name">${esc(d.fullName || 'Unknown name')}</div>
              <div class="match-sub">${esc([d.gender, d.registrationDate && 'Registered ' + d.registrationDate].filter(Boolean).join(' · '))}</div>
            </div>
            <div class="card-badges">${primaryBadge(r.record.name) || (oldIsPrimary ? makePrimaryButton(r.record) : "")}<span class="side-tag card-badge tone-green">New application</span></div>
          </div>
          ${fieldsHtml(d, { editPath: r.record.path, syncFrom: r.matches[0] })}
          ${fileRow(r.record)}
        </div>
      </div>`;

    const matches = has
      ? `<div class="matches">${r.matches.map((m, i) => matchHtml(m, i, r.matches.length)).join('')}</div>`
      : `<div class="matches"><div class="no-match">${ICONS.search} Not found in the old archive. This looks like a new applicant.</div></div>`;

    return `<article class="card result" data-row-path="${esc(r.record.path)}">${person}${matches}</article>`;
  }

  function matchHtml(m, i, total) {
    const d = m.record.data || {};
    const color = m.score >= 95 ? 'var(--green)' : m.score >= 70 ? 'var(--primary)' : 'var(--amber)';
    return `
      <div class="match">
        <div class="match-top">
          <div class="score" style="--p:${m.score};--c:${color}"><span>${m.score}%</span></div>
          <div class="match-info">
            <div class="match-name">${esc(d.fullName || 'Unknown')}</div>
            <div class="match-sub">${esc([d.gender, d.registrationDate && 'Applied ' + d.registrationDate].filter(Boolean).join(' · '))}</div>
          </div>
          <div class="card-badges">${primaryBadge(m.record.name)}<span class="side-tag card-badge tone-primary">Found in old archive${total > 1 ? ` · ${i + 1} of ${total}` : ''}</span></div>
        </div>
        ${fieldsHtml(d, { match: m, editPath: m.record.path })}
        ${fileRow(m.record)}
      </div>`;
  }

  function errorHtml(e) {
    return `
      <article class="card error-item">
        <div class="icon tone-red">${ICONS.warn}</div>
        <div style="flex:1;min-width:0">
          <div style="font-weight:650">${esc(e.reason)}</div>
          ${fileRow({ path: e.path, name: e.name, folder: e.path.slice(0, e.path.length - e.name.length - 1) })}
        </div>
      </article>`;
  }

  // ---------- file actions ----------
  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const p = btn.dataset.path;
    if (btn.dataset.act === 'view') {
      $('#viewerTitle').textContent = p.split(/[\\/]/).pop();
      $('#viewerFrame').src = '/api/file?path=' + encodeURIComponent(p);
      $('#viewerModal').classList.remove('hidden');
    } else if (btn.dataset.act === 'reveal') {
      const r = await fetch('/api/reveal', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: p }) });
      if (!r.ok) toast('Could not open the folder.', 'error');
    } else if (btn.dataset.act === 'copy') {
      try { await navigator.clipboard.writeText(p); toast('Path copied to clipboard.', 'success', 2000); }
      catch { toast(p, 'info', 6000); }
    } else if (btn.dataset.act === 'copy-value') {
      await copyTileValue(btn);
    } else if (btn.dataset.act === 'edit-value') {
      await editField(btn.dataset.path, btn.dataset.field);
    } else if (btn.dataset.act === 'sync-value') {
      await syncField(btn);
    } else if (btn.dataset.act === 'make-primary') {
      await makePrimary(btn);
    }
  });

  /** Copies text; falls back to a hidden textarea where the Clipboard API is blocked. Returns success. */
  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:-1000px;opacity:0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    }
  }

  async function copyTileValue(btn) {
    const value = btn.dataset.value;
    if (!(await copyText(value))) return toast(`Could not copy. Value: ${value}`, 'error', 6000);
    btn.innerHTML = ICONS.check;
    btn.classList.add('done');
    setTimeout(() => { btn.innerHTML = ICONS.copy; btn.classList.remove('done'); }, 1200);
    toast(`Copied ${value}`, 'success', 1800);
  }

  // ---------- modes ----------
  state.mode = store.get('mode', 'compare');
  function setMode(mode) {
    state.mode = mode;
    store.set('mode', mode);
    $$('.mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
    $('#compareView').classList.toggle('hidden', mode !== 'compare');
    $('#searchView').classList.toggle('hidden', mode !== 'search');
    $('#analyzeView').classList.toggle('hidden', mode !== 'analyze');
    $('#duplicatesView').classList.toggle('hidden', mode !== 'duplicates');
    if (state.es) $(`.progress-slot[data-for="${mode}"]`).append($('#progressCard'));
    if (mode === 'search') $('#searchQuery').focus();
  }
  $('#modes').addEventListener('click', (e) => {
    const b = e.target.closest('.mode');
    if (b) setMode(b.dataset.mode);
  });
  setMode(state.mode);

  // ---------- search ----------
  state.searchField = store.get('searchField', 'passport');
  $('#searchPath').value = store.get('searchPath', '') || store.get('oldPath', '');
  $('#searchPath').addEventListener('change', (e) => store.set('searchPath', e.target.value.trim()));

  // Icon paths for the "Look in" choices, by search field key.
  const FIELD_ICONS = {
    any: '<rect x="4" y="4" width="6" height="6" rx="1.5"/><rect x="14" y="4" width="6" height="6" rx="1.5"/><rect x="4" y="14" width="6" height="6" rx="1.5"/><rect x="14" y="14" width="6" height="6" rx="1.5"/>',
    passport: '<rect x="5" y="3" width="14" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M9 17h6"/>',
    nid: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="11" r="2"/><path d="M5.5 16c.6-1.6 1.7-2 3-2s2.400.4 3 2M14.500 10H18M14.500 14H18"/>',
    givenName: '<circle cx="12" cy="8" r="4"/><path d="M4.500 20c1-4 4-5.500 7.500-5.500s6.500 1.500 7.500 5.500"/>',
    surname: '<circle cx="9" cy="8" r="3.500"/><path d="M2.500 19.500c.7-3.500 3.200-5 6.500-5s5.800 1.500 6.500 5M15.500 4.800a3.500 3.500 0 0 1 0 6.400M18 14.900c2 .7 3.100 2.300 3.500 4.600"/>',
    email: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
    mobile: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17.500h2"/>',
    appId: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5M9 13h6M9 17h4"/>',
  };
  function renderFieldChips() {
    $('#fieldChips').innerHTML = (state.searchFields || []).map((f) => `
      <button class="segment ${state.searchField === f.key ? 'on' : ''}" data-field="${f.key}" aria-pressed="${state.searchField === f.key}">
        <span class="segment-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${FIELD_ICONS[f.key] || FIELD_ICONS.any}</svg></span>
        ${esc(f.label)}
      </button>`).join('');
  }
  $('#fieldChips').addEventListener('click', (e) => {
    const segment = e.target.closest('.segment');
    if (!segment) return;
    state.searchField = segment.dataset.field;
    store.set('searchField', state.searchField);
    renderFieldChips();
    $('#searchQuery').focus();
  });

  $('#searchBtn').onclick = startSearch;
  $('#searchQuery').addEventListener('keydown', (e) => e.key === 'Enter' && !state.es && startSearch());

  function startSearch() {
    const dir = $('#searchPath').value.trim();
    const q = $('#searchQuery').value.trim();
    if (!q) { $('#searchQuery').focus(); return toast('Type a value to search for.', 'error'); }
    if (!dir) return toast('Choose a folder to search in.', 'error');
    store.set('searchPath', dir);

    setRunning(true, 'search');
    $('#searchEmpty').classList.add('hidden');
    const es = new EventSource('/api/search?' + new URLSearchParams({ path: dir, q, field: state.searchField }));
    state.es = es;

    es.addEventListener('phase', (e) => { $('#progressPhase').textContent = JSON.parse(e.data).label; });
    es.addEventListener('discovered', (e) => {
      $('#progressCurrent').textContent = `Found ${JSON.parse(e.data).count.toLocaleString()} PDFs`;
    });
    es.addEventListener('progress', (e) => {
      const d = JSON.parse(e.data);
      $('#barFill').style.width = ((d.done / d.total) * 100).toFixed(1) + '%';
      $('#progressCount').textContent = `${d.done.toLocaleString()} / ${d.total.toLocaleString()}`;
      $('#progressCurrent').textContent = d.current;
    });
    es.addEventListener('done', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      state.search = JSON.parse(e.data);
      state.searchShown = 0;
      renderSearch();
    });
    es.addEventListener('fail', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      toast(JSON.parse(e.data).message, 'error', 6000);
      if (!state.search) $('#searchEmpty').classList.remove('hidden');
    });
    es.onerror = () => {
      if (!state.es) return;
      es.close();
      state.es = null;
      setRunning(false);
      toast('Lost connection to the server. Is it still running?', 'error', 6000);
    };
  }

  function renderSearch() {
    const s = state.search;
    $('#searchResultsSection').classList.remove('hidden');
    const fieldLabel = state.searchFields?.find((f) => f.key === s.field)?.label || s.field;
    $('#searchSummary').innerHTML = `
      <strong>${s.stats.found.toLocaleString()} PDF${s.stats.found === 1 ? '' : 's'} found</strong>
      <span>in ${s.stats.scanned.toLocaleString()} scanned · ${esc(fieldLabel)} · ${fmtMs(s.stats.ms)}</span>
      ${s.notFound.map((q) => `<span class="tag diff" title="No PDF contains this value">${ICONS.x}${esc(q)}</span>`).join('')}`;
    $('#searchResultsList').innerHTML = s.results.length ? '' : `<div class="card list-empty">No PDF in this folder contains “${esc(s.queries.join(', '))}”.</div>`;
    state.searchShown = 0;
    showMoreSearch();
  }

  function showMoreSearch() {
    const list = state.search.results;
    const slice = list.slice(state.searchShown, state.searchShown + PAGE);
    $('#searchResultsList').insertAdjacentHTML('beforeend', slice.map(foundHtml).join(''));
    state.searchShown += slice.length;
    const rest = list.length - state.searchShown;
    $('#searchMoreBtn').classList.toggle('hidden', rest <= 0);
    $('#searchMoreBtn').textContent = `Show ${Math.min(rest, PAGE)} more (${rest} remaining)`;
  }
  $('#searchMoreBtn').onclick = showMoreSearch;

  function highlight(value, queries) {
    let html = esc(value);
    for (const q of queries) {
      const words = q.split(/\s+/).filter((w) => w.length >= 2);
      for (const w of words) {
        const re = new RegExp(`(${esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'gi');
        html = html.replace(re, '<mark>$1</mark>');
      }
    }
    return html;
  }

  /** Search hits as tile keys: a name search hits fullName, shown on the matching given name / surname. */
  function searchHits(r) {
    const d = r.record.data || {};
    const hits = new Set(r.hits);
    if (hits.has('fullName')) {
      const words = r.queries.flatMap((q) => q.toUpperCase().split(/\s+/)).filter((w) => w.length >= 2);
      for (const k of ['givenName', 'surname']) {
        if (d[k] && words.some((w) => d[k].toUpperCase().split(/\s+/).some((n) => n.startsWith(w)))) hits.add(k);
      }
    }
    return hits;
  }

  /** A Search result: same card and boxes as a Compare new application, with the matched values highlighted. */
  function foundHtml(r) {
    const d = r.record.data || {};
    const hits = searchHits(r);
    const folder = r.record.relFolder === '.' ? 'Top folder' : r.record.relFolder;
    return `
      <article class="card search-result" data-row-path="${esc(r.record.path)}">
        <div class="matches">
          <div class="match">
            <div class="match-top">
              ${avatar(d.fullName)}
              <div class="match-info">
                <div class="match-name">${hits.has('fullName') ? highlight(d.fullName, r.queries) : esc(d.fullName || 'Unknown name')}</div>
                <div class="match-sub">${esc([d.gender, d.registrationDate && 'Registered ' + d.registrationDate, folder].filter(Boolean).join(' · '))}</div>
              </div>
              ${primaryBadge(r.record.name) ? `<div class="card-badges">${primaryBadge(r.record.name)}</div>` : ''}
            </div>
            ${fieldsHtml(d, { editPath: r.record.path, search: { hits, queries: r.queries } })}
            ${fileRow(r.record)}
          </div>
        </div>
      </article>`;
  }

  // ---------- analyzer ----------
  // Columns for the Analyzer's filter box and CSV export (the cards use the shared boxes).
  const ANALYZE_COLS = [
    ['givenName', 'Given Name'], ['surname', 'Surname'], ['passportNo', 'Passport', true],
    ['nid', 'NID', true], ['dob', 'Date of Birth', true], ['applicationId', 'Application ID', true],
    ['phone', 'Phone No', true], ['email', 'Email Address'], ['registrationDate', 'Web Registration Date', true],
    ['journeyDate', 'Date of Journey', true],
  ];
  const analyzeValue = (d, k) => (k === 'phone' ? d.phone || d.mobile || '' : d[k] || '');

  // ---------- web registration validity ----------
  // A web registration stays valid for 30 days. What matters is whether it is still
  // valid on the applicant's IVAC slot date, so every registration is checked against
  // the first slot date that is today or later. On every load the page asks the server
  // for the slot dates; the server downloads them and keeps the last list in its
  // database for when it is offline. With no list at all, today is used.
  const REG_VALID_DAYS = 30;
  const REG_WARN_DAYS = 5;
  const DAY_MS = 86400000;
  const MONTHS = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };
  const MONTH_NAMES = Object.keys(MONTHS);
  function parseFormDate(s) {
    const m = String(s || '').trim().match(/^(\d{1,2})[-/ ]([A-Za-z]{3})[-/ ](\d{4})$/);
    if (!m) return null;
    const mon = MONTHS[m[2].toUpperCase()];
    if (mon === undefined) return null;
    return new Date(Number(m[3]), mon, Number(m[1]));
  }
  const isoToDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const formDateOf = (date) => `${String(date.getDate()).padStart(2, '0')}-${MONTH_NAMES[date.getMonth()]}-${date.getFullYear()}`;
  const shortDateOf = (date) => formDateOf(date).slice(0, 6); // "17-DEC"

  state.slotDates = BOOT.slotDates?.dates || [];
  state.slotSource = state.slotDates.length ? 'saved' : 'none'; // live | saved | none

  /** Asks the server for the IVAC slot dates (on every app load) and redraws anything showing a status. */
  async function loadSlotDates() {
    try {
      const out = await getJson('/api/slot-dates');
      state.slotDates = Array.isArray(out.dates) ? out.dates : [];
      state.slotSource = out.source || (state.slotDates.length ? 'saved' : 'none');
      if (out.source !== 'live') {
        const fallback = state.slotDates.length ? 'using the last saved list' : 'checking registrations against today';
        toast(`Could not download IVAC slot dates (${out.error || 'unknown error'}); ${fallback}.`, 'error', 7000);
      }
    } catch (err) {
      toast(`Could not reach the app server for slot dates (${err.message}).`, 'error', 7000);
    }
    refreshRegistrationViews();
  }
  async function getJson(url) {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`Server error (${res.status})`);
    return res.json();
  }

  /** The date registrations are checked against: the first slot date that is today or later, else today. */
  function checkDate() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const next = state.slotDates.map(isoToDate).find((d) => d >= today);
    return next ? { date: next, slot: true, label: formDateOf(next), short: shortDateOf(next) } : { date: today, slot: false, label: 'today', short: 'today' };
  }

  /** Returns { age, left, status, ref } for a registration date (days counted up to the check date), or null when unreadable. */
  function registrationStatus(dateStr) {
    const d = parseFormDate(dateStr);
    if (!d) return null;
    const ref = checkDate();
    const age = Math.round((ref.date - d) / DAY_MS);
    const left = REG_VALID_DAYS - age;
    const status = age >= REG_VALID_DAYS ? 'expired' : left < REG_WARN_DAYS ? 'expiring' : 'ok';
    return { age, left, status, ref };
  }
  /** Days a journey date falls before the check date; 0 or less when it is on or after it, or unreadable. */
  function daysBeforeSlot(dateStr) {
    const d = parseFormDate(dateStr);
    return d ? Math.round((checkDate().date - d) / DAY_MS) : 0;
  }
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const regTitle = (st) => (st.ref.slot
    ? `Registered ${plural(st.age, 'day')} before the ${st.ref.label} slot (valid ${REG_VALID_DAYS} days)`
    : `Registered ${plural(st.age, 'day')} ago (valid ${REG_VALID_DAYS} days)`);

  function registrationBadge(st) {
    if (!st || st.status === 'ok') return '';
    if (st.status === 'expired') {
      const text = st.ref.slot ? `Expired for ${st.ref.short} slot` : st.age === REG_VALID_DAYS ? 'Expired today' : `Expired ${plural(st.age - REG_VALID_DAYS, 'day')} ago`;
      return `<span class="tag diff" title="${regTitle(st)}">${ICONS.x}${text}</span>`;
    }
    const text = st.ref.slot ? `${plural(st.left, 'day')} left on ${st.ref.short}` : `${plural(st.left, 'day')} left`;
    return `<span class="tag warn" title="${regTitle(st)}">${ICONS.clock}${text}</span>`;
  }

  /** Summary tag naming the date registrations are checked against. */
  function checkDateTag() {
    const ref = checkDate();
    if (!ref.slot) return `<span class="tag warn" title="IVAC slot dates could not be loaded">${ICONS.clock}Checked against today</span>`;
    const saved = state.slotSource === 'saved' ? ' (saved list)' : '';
    return `<span class="tag reason" title="Validity is checked for the next IVAC slot date${saved}">${ICONS.calendar}Checked for ${ref.label} slot${saved}</span>`;
  }

  /** Header chip: the next IVAC slot date that registrations are checked against. */
  function renderSlotChip() {
    const chip = $('#slotChip');
    const ref = checkDate();
    chip.hidden = false;
    if (!ref.slot) {
      chip.className = 'slot-chip none';
      chip.title = 'IVAC slot dates could not be loaded, so registrations are checked against today.';
      chip.innerHTML = `${ICONS.calendar}<span>No slot dates</span>`;
      return;
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.round((ref.date - today) / DAY_MS);
    const when = days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`;
    chip.className = `slot-chip ${days === 0 ? 'today' : ''}`;
    chip.title = `Web registrations are checked for this IVAC slot date${state.slotSource === 'saved' ? ' (from the last saved list; the live list could not be loaded)' : ''}.`;
    chip.innerHTML = `${ICONS.calendar}<span class="slot-chip-label">Next slot</span><strong>${ref.label}</strong><span class="slot-chip-when">${when}</span>`;
  }

  /** Redraws the lists whose registration status depends on the check date. */
  function refreshRegistrationViews() {
    renderSlotChip();
    if (state.analyze) renderAnalyze();
    if (state.data) renderResults();
    if (state.search) renderSearch();
  }

  $('#analyzePath').value = store.get('analyzePath', '') || store.get('oldPath', '');
  $('#analyzePath').addEventListener('change', (e) => store.set('analyzePath', e.target.value.trim()));
  $('#analyzeBtn').onclick = startAnalyze;
  $('#analyzePath').addEventListener('keydown', (e) => e.key === 'Enter' && !state.es && startAnalyze());

  function startAnalyze() {
    const dir = $('#analyzePath').value.trim();
    if (!dir) return toast('Choose a folder to analyze.', 'error');
    store.set('analyzePath', dir);

    setRunning(true, 'analyze');
    $('#analyzeEmpty').classList.add('hidden');
    const es = new EventSource('/api/analyze?' + new URLSearchParams({ path: dir }));
    state.es = es;

    es.addEventListener('phase', (e) => { $('#progressPhase').textContent = JSON.parse(e.data).label; });
    es.addEventListener('discovered', (e) => {
      $('#progressCurrent').textContent = `Found ${JSON.parse(e.data).count.toLocaleString()} PDFs`;
    });
    es.addEventListener('progress', (e) => {
      const d = JSON.parse(e.data);
      $('#barFill').style.width = ((d.done / d.total) * 100).toFixed(1) + '%';
      $('#progressCount').textContent = `${d.done.toLocaleString()} / ${d.total.toLocaleString()}`;
      $('#progressCurrent').textContent = d.current;
    });
    es.addEventListener('done', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      state.analyze = JSON.parse(e.data);
      $('#analyzeFilter').value = '';
      state.analyzeTab = 'all';
      $$('#analyzeTabs .tab').forEach((t) => t.classList.toggle('active', t.dataset.status === 'all'));
      renderAnalyze();
    });
    es.addEventListener('fail', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      toast(JSON.parse(e.data).message, 'error', 6000);
      if (!state.analyze) $('#analyzeEmpty').classList.remove('hidden');
    });
    es.onerror = () => {
      if (!state.es) return;
      es.close();
      state.es = null;
      setRunning(false);
      toast('Lost connection to the server. Is it still running?', 'error', 6000);
    };
  }

  state.analyzeTab = 'all';
  const rowStatus = (r) => registrationStatus(r.data.registrationDate)?.status || 'nodate';

  function analyzeFiltered() {
    const q = $('#analyzeFilter').value.trim().toLowerCase();
    let rows = state.analyze?.rows || [];
    if (state.analyzeTab === 'primary') rows = rows.filter((r) => isPrimaryName(r.name));
    else if (state.analyzeTab !== 'all') rows = rows.filter((r) => rowStatus(r) === state.analyzeTab);
    if (!q) return rows;
    return rows.filter((r) => ANALYZE_COLS.some(([k]) => analyzeValue(r.data, k).toLowerCase().includes(q)) || r.path.toLowerCase().includes(q));
  }
  $('#analyzeTabs').addEventListener('click', (e) => {
    const b = e.target.closest('.tab');
    if (!b || !state.analyze) return;
    state.analyzeTab = b.dataset.status;
    $$('#analyzeTabs .tab').forEach((t) => t.classList.toggle('active', t === b));
    renderAnalyze();
  });

  function renderAnalyze() {
    const a = state.analyze;
    $('#analyzeResultsSection').classList.remove('hidden');
    const list = analyzeFiltered();
    const filtered = list.length !== a.rows.length ? ` · ${list.length.toLocaleString()} shown` : '';
    const counts = updateAnalyzeCounts();
    $('#analyzeSummary').innerHTML = `
      <strong>${a.stats.readable.toLocaleString()} applicant${a.stats.readable === 1 ? '' : 's'}</strong>
      <span>from ${a.stats.scanned.toLocaleString()} PDFs · ${fmtMs(a.stats.ms)}${filtered}</span>
      ${checkDateTag()}
      ${counts.nodate ? `<span class="tag" title="PDFs with no web registration date">${ICONS.warn}${counts.nodate} without a date</span>` : ''}
      ${a.stats.unreadable ? `<span class="tag diff" title="PDFs with no readable form text">${ICONS.warn}${a.stats.unreadable} unreadable</span>` : ''}`;
    $('#analyzeList').innerHTML = list.length ? '' : '<div class="card list-empty">No applicants in this group match.</div>';
    state.analyzeList = list;
    state.analyzeShown = 0;
    showMoreAnalyze();
  }

  function updateAnalyzeCounts() {
    const rows = state.analyze.rows;
    const counts = { all: rows.length, ok: 0, expiring: 0, expired: 0, nodate: 0, primary: 0 };
    for (const r of rows) {
      counts[rowStatus(r)]++;
      if (isPrimaryName(r.name)) counts.primary++;
    }
    $('#acAll').textContent = counts.all;
    $('#acOk').textContent = counts.ok;
    $('#acExpiring').textContent = counts.expiring;
    $('#acExpired').textContent = counts.expired;
    $('#acPrimary').textContent = counts.primary;
    return counts;
  }

  /** "25-OCT-2026" -> "2026-10-25" for <input type="date">. */
  function toIsoDate(formDate) {
    const d = parseFormDate(formDate);
    if (!d) return '';
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  /** An Analyzer row: same card and boxes as Compare / Search, with the registration status in the header. */
  function analyzeCardHtml(r, i) {
    const d = r.data;
    const fullName = [d.givenName, d.surname].filter(Boolean).join(' ');
    // Right side of the header: Primary first, then the registration status.
    const badges = primaryBadge(r.name) + registrationBadge(registrationStatus(d.registrationDate));
    return `
      <article class="card search-result" data-row-path="${esc(r.path)}" data-index="${i}">
        <div class="matches">
          <div class="match">
            <div class="match-top">
              ${avatar(fullName)}
              <div class="match-info">
                <div class="match-name">${esc(fullName || 'Unknown name')}</div>
                <div class="match-sub">${esc([`Applicant #${i + 1}`, d.gender, r.relFolder && r.relFolder !== '.' ? r.relFolder : ''].filter(Boolean).join(' · '))}</div>
              </div>
              ${badges ? `<div class="card-badges">${badges}</div>` : ''}
            </div>
            ${fieldsHtml(d, { editPath: r.path })}
            ${fileRow(r)}
          </div>
        </div>
      </article>`;
  }

  function showMoreAnalyze() {
    const list = state.analyzeList || [];
    const slice = list.slice(state.analyzeShown, state.analyzeShown + PAGE);
    $('#analyzeList').insertAdjacentHTML('beforeend', slice.map((r, i) => analyzeCardHtml(r, state.analyzeShown + i)).join(''));
    state.analyzeShown += slice.length;
    const rest = list.length - state.analyzeShown;
    $('#analyzeMoreBtn').classList.toggle('hidden', rest <= 0);
    $('#analyzeMoreBtn').textContent = `Show ${Math.min(rest, PAGE)} more (${rest} remaining)`;
  }
  $('#analyzeMoreBtn').onclick = showMoreAnalyze;
  let analyzeFilterTimer;
  $('#analyzeFilter').addEventListener('input', () => {
    clearTimeout(analyzeFilterTimer);
    analyzeFilterTimer = setTimeout(() => state.analyze && renderAnalyze(), 120);
  });

  // ---------- editing PDF values (registration date, other fields) ----------
  const NAME_FIELDS = ['givenName', 'surname'];
  const EDIT_NOTE = "A backup of the original is saved in the app's .cache/backups folder.";

  // Calendar buttons open the hidden date input that sits in the same tile.
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act="regdate"], [data-act="pick-date"]');
    if (!btn) return;
    const input = btn.closest('.datum, .kv').querySelector('input[type="date"]');
    try { input.showPicker(); } catch { input.focus(); input.click(); }
  });

  /** Every file shown in a Compare result: the new application and each old-archive match. */
  const compareRecords = (r) => [r.record, ...r.matches.map((m) => m.record)];
  const compareHasPath = (path) => !!state.data?.results.some((r) => compareRecords(r).some((rec) => rec.path === path));

  /** The file being edited, from the Analyzer, Search or Compare results: { name, data }. */
  function findEditableRecord(path) {
    const row = state.analyze?.rows.find((r) => r.path === path);
    if (row) return row;
    const found = state.search?.results.find((r) => r.record.path === path);
    if (found) return found.record;
    for (const r of state.data?.results || []) {
      const rec = compareRecords(r).find((x) => x.path === path);
      if (rec) return rec;
    }
    return null;
  }

  async function postJson(url, body) {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `Server error (${res.status})`);
    return out;
  }

  /** "2026-11-28" -> "28 Nov 2026" for dialogs. */
  function isoLabel(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  // Web registration date: rewrites the margin line and the signature date.
  document.addEventListener('change', async (e) => {
    const input = e.target.closest('.regdate-input');
    if (!input || !input.value) return;
    const path = input.dataset.path;
    const row = findEditableRecord(path);
    if (!row) return;
    const ok = await confirmDialog({
      title: 'Change web registration date?',
      message: 'Both dates printed in this PDF will be rewritten.',
      details: [['Current date', row.data.registrationDate || '—'], ['New date', isoLabel(input.value)], ['File', row.name]],
      note: EDIT_NOTE,
      confirmText: 'Change date',
      icon: ICONS.calendar,
    });
    if (!ok) {
      input.value = toIsoDate(row.data.registrationDate);
      return;
    }
    const card = input.closest('article');
    card?.classList.add('saving');
    try {
      const out = await postJson('/api/registration-date', { path, date: input.value });
      await applyRecordPatch(path, { registrationDate: out.registrationDate });
      const sig = { updated: 'and signature date updated', added: 'updated, signature date added' }[out.signatureDate] || 'updated (no signature date line found)';
      toast(`Date set to ${out.registrationDate}: margin line ${sig}.`, 'success');
    } catch (err) {
      card?.classList.remove('saving');
      input.value = toIsoDate(row.data.registrationDate);
      toast(`Could not change the date: ${err.message}`, 'error', 6000);
    }
  });

  // Date of birth (and any other calendar field): pick a date, confirm, save.
  document.addEventListener('change', async (e) => {
    const input = e.target.closest('.field-date-input');
    if (!input || !input.value) return;
    const { path, field } = input.dataset;
    const row = findEditableRecord(path);
    const def = fieldDef(field);
    if (!row || !def) return;
    const ok = await confirmDialog({
      title: `Change ${def.label.toLowerCase()}?`,
      message: `The ${def.label.toLowerCase()} printed in this PDF will be rewritten.`,
      details: [['Current', row.data[field] || '—'], ['New', isoLabel(input.value)], ['File', row.name]],
      note: EDIT_NOTE,
      confirmText: 'Change date',
      icon: ICONS.calendar,
    });
    if (!ok) {
      input.value = toIsoDate(row.data[field]);
      return;
    }
    const card = input.closest('article');
    card?.classList.add('saving');
    try {
      const out = await saveField(path, field, input.value);
      toast(`${def.label} set to ${out.value}.`, 'success');
    } catch (err) {
      card?.classList.remove('saving');
      input.value = toIsoDate(row.data[field]);
      toast(`Could not change ${def.label.toLowerCase()}: ${err.message}`, 'error', 6000);
    }
  });

  /** Pencil button: popup with the current value; saving rewrites the PDF. */
  async function editField(path, field) {
    const row = findEditableRecord(path);
    const def = fieldDef(field);
    if (!row || !def) return;
    const out = await openDialog({
      title: `Edit ${def.label.toLowerCase()}`,
      message: `This changes the ${def.label.toLowerCase()} printed in the PDF.`,
      details: [['File', row.name]],
      input: { label: `New ${def.label.toLowerCase()}`, value: row.data[field] || '', inputmode: def.inputmode },
      note: NAME_FIELDS.includes(field)
        ? `${EDIT_NOTE} The name under the barcode is not changed.`
        : EDIT_NOTE,
      confirmText: 'Save',
      icon: ICONS.edit,
      onSubmit: (value) => saveField(path, field, value),
    });
    if (out) toast(`${def.label} set to ${out.value}.`, 'success');
  }

  /** Sync button: copies the old file's value into the new application's PDF after a confirm. */
  async function syncField(btn) {
    const { path, field, value, from } = btn.dataset;
    const row = findEditableRecord(path);
    const def = fieldDef(field);
    if (!row || !def) return;
    const ok = await confirmDialog({
      title: `Copy ${def.label.toLowerCase()} from the old file?`,
      message: `The new application's ${def.label.toLowerCase()} will be replaced with the value from the old archive.`,
      change: {
        before: { label: 'New application now', value: row.data[field] || '', file: row.name },
        after: { label: 'From old archive', value, file: from },
      },
      note: EDIT_NOTE,
      confirmText: 'Copy to new PDF',
      tone: 'amber',
      icon: ICONS.sync,
    });
    if (!ok) return;
    const card = btn.closest('article');
    card?.classList.add('saving');
    try {
      const out = await saveField(path, field, value);
      toast(`${def.label} copied from the old file: ${out.value}.`, 'success');
    } catch (err) {
      card?.classList.remove('saving');
      toast(`Could not copy ${def.label.toLowerCase()}: ${err.message}`, 'error', 6000);
    }
  }

  /** "X.pdf" -> "X--pp.pdf" (with the saved mark), matching the server's rename. */
  const primaryName = (name) => name.replace(/(\.[^.]+)?$/, (ext) => `${primaryMark()}${ext}`);

  /** Make Primary button: renames the file to add the primary mark after a confirm. */
  async function makePrimary(btn) {
    const path = btn.dataset.path;
    const row = findEditableRecord(path);
    if (!row) return;
    const ok = await confirmDialog({
      title: 'Make this the primary file?',
      message: `The file will be renamed to end with ${primaryMark()}. Nothing inside the PDF changes.`,
      change: {
        before: { label: 'Current name', value: row.name },
        after: { label: 'New name', value: primaryName(row.name) },
      },
      confirmText: 'Make Primary',
      icon: ICONS.check,
    });
    if (!ok) return;
    const card = btn.closest('article');
    card?.classList.add('saving');
    try {
      const out = await postJson('/api/make-primary', { path });
      applyRename(path, out.path, out.name);
      toast(`Renamed to ${out.name}.`, 'success');
    } catch (err) {
      card?.classList.remove('saving');
      toast(`Could not make it primary: ${err.message}`, 'error', 6000);
    }
  }

  /** Points every view at the renamed file and redraws the cards that show it. */
  function applyRename(oldPath, newPath, newName) {
    const fix = (rec) => (rec.path === oldPath ? { ...rec, path: newPath, name: newName } : rec);
    const fixResult = (r) => (r.record ? { ...r, record: fix(r.record), matches: r.matches.map((m) => ({ ...m, record: fix(m.record) })) } : r);
    if (state.data) {
      const results = state.data.results.map(fixResult);
      state.data = { ...state.data, results };
      state.filtered = (state.filtered || []).map(fixResult);
      for (const card of $$('article.result[data-row-path]')) {
        const key = card.dataset.rowPath === oldPath ? newPath : card.dataset.rowPath;
        const result = results.find((x) => x.record.path === key);
        if (result && compareRecords(result).some((rec) => rec.path === newPath)) card.outerHTML = resultHtml(result);
      }
      $('#countPrimary').textContent = results.filter(isPrimaryResult).length;
    }
    if (state.search?.results.some((r) => r.record.path === oldPath)) applySearchUpdate(oldPath, fix);
    if (state.analyze?.rows.some((r) => r.path === oldPath)) {
      const fixRow = (r) => (r.path === oldPath ? { ...r, path: newPath, name: newName } : r);
      state.analyze = { ...state.analyze, rows: state.analyze.rows.map(fixRow) };
      state.analyzeList = (state.analyzeList || []).map(fixRow);
      const card = $$('#analyzeList article[data-row-path]').find((el) => el.dataset.rowPath === oldPath);
      const row = state.analyze.rows.find((r) => r.path === newPath);
      if (card && row) card.outerHTML = analyzeCardHtml(row, Number(card.dataset.index));
    }
  }

  /** Saves one field to the PDF and updates every card that shows the file. Throws on failure. */
  async function saveField(path, field, value) {
    const out = await postJson('/api/edit-field', { path, field, value });
    const patch = { [field]: out.value };
    if (NAME_FIELDS.includes(field)) patch.fullName = out.data?.fullName;
    await applyRecordPatch(path, patch);
    return out;
  }

  /** Applies changed values for one file to the Analyzer and Compare views. */
  async function applyRecordPatch(path, patch) {
    if (state.analyze?.rows.some((r) => r.path === path)) applyAnalyzePatch(path, patch);
    if (state.search?.results.some((r) => r.record.path === path)) applySearchUpdate(path, (rec) => ({ ...rec, data: { ...rec.data, ...patch } }));
    if (compareHasPath(path)) await applyComparePatch(path, patch);
  }

  /** Replaces the Search result for `path` using `fix(record)` and redraws its card. */
  function applySearchUpdate(path, fix) {
    const target = state.search.results.find((r) => r.record.path === path);
    if (!target) return;
    const updated = { ...target, record: fix(target.record) };
    state.search = { ...state.search, results: state.search.results.map((r) => (r === target ? updated : r)) };
    const card = $$('#searchResultsList article[data-row-path]').find((el) => el.dataset.rowPath === path);
    if (card) card.outerHTML = foundHtml(updated);
  }

  function applyAnalyzePatch(path, patch) {
    const update = (r) => (r.path === path ? { ...r, data: { ...r.data, ...patch } } : r);
    state.analyze = { ...state.analyze, rows: state.analyze.rows.map(update) };
    state.analyzeList = (state.analyzeList || []).map(update);
    const card = $$('#analyzeList article[data-row-path]').find((el) => el.dataset.rowPath === path);
    const row = state.analyze.rows.find((r) => r.path === path);
    if (card && row) card.outerHTML = analyzeCardHtml(row, Number(card.dataset.index));
    updateAnalyzeCounts();
  }

  /**
   * Updates the file wherever it appears in Compare (as a new application or
   * an old match), re-checks same/different for those cards, and redraws them.
   */
  async function applyComparePatch(path, patch) {
    const fix = (rec) => (rec.path === path ? { ...rec, data: { ...rec.data, ...patch } } : rec);
    let results = state.data.results.map((r) => ({ ...r, record: fix(r.record), matches: r.matches.map((m) => ({ ...m, record: fix(m.record) })) }));

    const touched = results.filter((r) => r.matches.length && compareRecords(r).some((rec) => rec.path === path));
    const pairs = touched.flatMap((r) => r.matches.map((m) => ({ a: r.record.data, b: m.record.data })));
    if (pairs.length) {
      try {
        const { results: checks } = await postJson('/api/compare-fields', { pairs });
        let i = 0;
        const rechecked = new Map(touched.map((r) => [r.record.path, { ...r, matches: r.matches.map((m) => ({ ...m, ...checks[i++] })) }]));
        results = results.map((r) => rechecked.get(r.record.path) || r);
      } catch {
        toast('Saved, but the same/different marks could not be refreshed. Run Compare again to update them.', 'info', 6000);
      }
    }

    const byPath = new Map(results.map((r) => [r.record.path, r]));
    state.data = { ...state.data, results };
    state.filtered = (state.filtered || []).map((r) => (r.record ? byPath.get(r.record.path) || r : r));
    for (const card of $$('article.result[data-row-path]')) {
      const result = byPath.get(card.dataset.rowPath);
      if (result && compareRecords(result).some((rec) => rec.path === path)) card.outerHTML = resultHtml(result);
    }
  }

  $('#analyzeExportBtn').onclick = () => {
    if (!state.analyze) return;
    const rows = [[...ANALYZE_COLS.map(([, label]) => label), 'File']];
    for (const r of analyzeFiltered()) rows.push([...ANALYZE_COLS.map(([k]) => analyzeValue(r.data, k)), r.path]);
    downloadCsv(rows, 'bdg-analyze');
  };

  // ---------- duplicate finder ----------
  state.dupField = store.get('dupField', 'any');
  $('#dupPath').value = store.get('dupPath', '') || store.get('oldPath', '');
  $('#dupPath').addEventListener('change', (e) => store.set('dupPath', e.target.value.trim()));

  function renderDupChips() {
    $('#dupChips').innerHTML = (state.dupFields || []).map((f) => `
      <button class="chip ${state.dupField === f.key ? 'on' : ''}" data-field="${f.key}">
        <span class="dot"></span>${esc(f.label)}
      </button>`).join('');
  }
  $('#dupChips').addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    state.dupField = chip.dataset.field;
    store.set('dupField', state.dupField);
    renderDupChips();
  });

  $('#dupBtn').onclick = startDuplicates;
  $('#dupPath').addEventListener('keydown', (e) => e.key === 'Enter' && !state.es && startDuplicates());

  function startDuplicates() {
    const dir = $('#dupPath').value.trim();
    if (!dir) return toast('Choose a folder to check.', 'error');
    store.set('dupPath', dir);

    setRunning(true, 'duplicates');
    $('#dupEmpty').classList.add('hidden');
    const es = new EventSource('/api/duplicates?' + new URLSearchParams({ path: dir, field: state.dupField }));
    state.es = es;

    es.addEventListener('phase', (e) => { $('#progressPhase').textContent = JSON.parse(e.data).label; });
    es.addEventListener('discovered', (e) => {
      $('#progressCurrent').textContent = `Found ${JSON.parse(e.data).count.toLocaleString()} PDFs`;
    });
    es.addEventListener('progress', (e) => {
      const d = JSON.parse(e.data);
      $('#barFill').style.width = ((d.done / d.total) * 100).toFixed(1) + '%';
      $('#progressCount').textContent = `${d.done.toLocaleString()} / ${d.total.toLocaleString()}`;
      $('#progressCurrent').textContent = d.current;
    });
    es.addEventListener('done', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      state.dup = JSON.parse(e.data);
      $('#dupFilter').value = '';
      renderDuplicates();
    });
    es.addEventListener('fail', (e) => {
      es.close();
      state.es = null;
      setRunning(false);
      toast(JSON.parse(e.data).message, 'error', 6000);
      if (!state.dup) $('#dupEmpty').classList.remove('hidden');
    });
    es.onerror = () => {
      if (!state.es) return;
      es.close();
      state.es = null;
      setRunning(false);
      toast('Lost connection to the server. Is it still running?', 'error', 6000);
    };
  }

  function dupFiltered() {
    const q = $('#dupFilter').value.trim().toLowerCase();
    const groups = state.dup?.groups || [];
    if (!q) return groups;
    return groups.filter((g) =>
      g.value.toLowerCase().includes(q) || g.label.toLowerCase().includes(q) ||
      g.records.some((r) => r.path.toLowerCase().includes(q) || Object.values(r.data).some((v) => String(v).toLowerCase().includes(q))));
  }

  function renderDuplicates() {
    const d = state.dup;
    $('#dupResultsSection').classList.remove('hidden');
    const list = dupFiltered();
    const fieldLabel = state.dupFields?.find((f) => f.key === d.field)?.label || d.field;
    const filtered = list.length !== d.groups.length ? ` · ${list.length.toLocaleString()} shown` : '';
    $('#dupSummary').innerHTML = d.stats.groups
      ? `<strong>${d.stats.groups.toLocaleString()} duplicate group${d.stats.groups === 1 ? '' : 's'}</strong>
         <span>${d.stats.files.toLocaleString()} files involved · ${d.stats.scanned.toLocaleString()} PDFs scanned · ${esc(fieldLabel)} · ${fmtMs(d.stats.ms)}${filtered}</span>
         ${d.stats.unreadable ? `<span class="tag diff" title="PDFs with no readable form text">${ICONS.warn}${d.stats.unreadable} unreadable</span>` : ''}`
      : `<strong>No duplicates</strong>
         <span>${d.stats.scanned.toLocaleString()} PDFs scanned · ${esc(fieldLabel)} · ${fmtMs(d.stats.ms)}</span>
         ${d.stats.unreadable ? `<span class="tag diff" title="PDFs with no readable form text">${ICONS.warn}${d.stats.unreadable} unreadable</span>` : ''}`;
    $('#dupList').innerHTML = list.length ? '' : `<div class="card list-empty">${d.stats.groups ? 'No duplicate groups match this filter.' : 'Every PDF in this folder is unique by ' + esc(fieldLabel) + '.'}</div>`;
    state.dupList = list;
    state.dupShown = 0;
    showMoreDuplicates();
  }

  // which extracted field each duplicate key reads from
  const DUP_SOURCE = {
    passport: ['passportNo'], nid: ['nid'], givenName: ['givenName'], surname: ['surname'],
    email: ['email'], phone: ['mobile', 'phone'], appId: ['applicationId'],
  };
  const DUP_ITEM_FIELDS = [
    ['passportNo', 'Passport', true], ['nid', 'NID', true], ['applicationId', 'App. ID', true],
    ['mobile', 'Mobile', true], ['phone', 'Phone', true], ['email', 'Email'], ['registrationDate', 'Registered', true],
  ];

  function dupGroupHtml(g, i) {
    const matchKeys = new Set(DUP_SOURCE[g.key] || []);
    const items = g.records.map((r, j) => {
      const d = r.data;
      const name = [d.givenName, d.surname].filter(Boolean).join(' ') || r.name;
      const nameHit = matchKeys.has('givenName') || matchKeys.has('surname');
      const facts = DUP_ITEM_FIELDS.filter(([k]) => d[k]).map(([k, label, mono]) => `
          <div class="dup-fact ${matchKeys.has(k) ? 'hit' : ''}">
            <span class="dup-fact-label">${label}</span>
            <span class="dup-fact-value ${mono ? 'mono' : ''}">${esc(d[k])}</span>
          </div>`).join('');
      return `
        <div class="dup-item">
          <div class="dup-item-head">
            <span class="dup-index">${j + 1}</span>
            <div class="dup-item-name ${nameHit ? 'hit' : ''}">${esc(name)}</div>
          </div>
          <div class="dup-facts">${facts}</div>
          ${fileRow(r)}
        </div>`;
    }).join('');
    return `
      <article class="card dup-group">
        <div class="dup-head">
          <span class="dup-icon">${ICONS.copy}</span>
          <div class="dup-head-text">
            <div class="dup-title"><span class="dup-title-label">${esc(g.label)}</span><span class="dup-title-value">${esc(g.value)}</span></div>
            <div class="person-meta">Group #${i + 1} · ${g.records.length} PDFs have this same ${esc(g.label.toLowerCase())}</div>
          </div>
          <span class="dup-count">${g.records.length} files</span>
        </div>
        <div class="dup-items cols-${Math.min(g.records.length, 4)}">${items}</div>
      </article>`;
  }

  function showMoreDuplicates() {
    const list = state.dupList || [];
    const slice = list.slice(state.dupShown, state.dupShown + PAGE);
    $('#dupList').insertAdjacentHTML('beforeend', slice.map((g, i) => dupGroupHtml(g, state.dupShown + i)).join(''));
    state.dupShown += slice.length;
    const rest = list.length - state.dupShown;
    $('#dupMoreBtn').classList.toggle('hidden', rest <= 0);
    $('#dupMoreBtn').textContent = `Show ${Math.min(rest, PAGE)} more (${rest} remaining)`;
  }
  $('#dupMoreBtn').onclick = showMoreDuplicates;
  let dupFilterTimer;
  $('#dupFilter').addEventListener('input', () => {
    clearTimeout(dupFilterTimer);
    dupFilterTimer = setTimeout(() => state.dup && renderDuplicates(), 120);
  });

  $('#dupExportBtn').onclick = () => {
    if (!state.dup) return;
    const rows = [['Group', 'Matched On', 'Shared Value', 'Given Name', 'Surname', 'Passport', 'NID', 'Application ID', 'Phone', 'Email', 'Web Registration Date', 'File']];
    dupFiltered().forEach((g, i) => {
      for (const r of g.records) {
        const d = r.data;
        rows.push([i + 1, g.label, g.value, d.givenName, d.surname, d.passportNo, d.nid, d.applicationId, d.phone || d.mobile, d.email, d.registrationDate, r.path]);
      }
    });
    downloadCsv(rows, 'bdg-duplicates');
  };

  // ---------- export ----------
  $('#exportBtn').onclick = () => {
    if (!state.data) return;
    const cols = ['Status', 'New Name', 'New Passport', 'New NID', 'New DOB', 'New Father', 'New File',
      'Old Name', 'Old Passport', 'Old NID', 'Old DOB', 'Old Father', 'Match Score', 'Matched By', 'Differences', 'Old File'];
    const rows = [cols];
    const ruleLabel = (k) => state.rules.find((r) => r.key === k)?.label || k;
    for (const r of state.data.results) {
      const d = r.record.data || {};
      const base = [d.fullName, d.passportNo, d.nid, d.dob, d.fatherName, r.record.path];
      if (!r.matches.length) rows.push(['NOT FOUND', ...base, '', '', '', '', '', '', '', '', '']);
      for (const m of r.matches) {
        const o = m.record.data || {};
        rows.push(['FOUND', ...base, o.fullName, o.passportNo, o.nid, o.dob, o.fatherName, m.score, m.reasons.map(ruleLabel).join('; '), m.diff.join('; '), m.record.path]);
      }
    }
    for (const e of state.data.errors) rows.push(['UNREADABLE', '', '', '', '', '', e.path, '', '', '', '', '', '', '', e.reason, '']);
    downloadCsv(rows, 'bdg-compare');
  };

  function downloadCsv(rows, prefix) {
    const csv = rows.map((row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${prefix}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
})();
