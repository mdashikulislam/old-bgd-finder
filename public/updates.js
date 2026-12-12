// New versions, the Updates section of Settings, and Quit.
//
// - A bar under the header says when a newer version is out (Update now, or a
//   download link when this copy cannot replace itself).
// - Installing shows progress; the app restarts and this page reloads by itself.
// - Settings shows the version, update options, the data folder and Quit.
(() => {
  'use strict';

  const POLL_INSTALL_MS = 700;
  const POLL_RESTART_MS = 1500;
  const RESTART_GIVE_UP_MS = 300_000; // the old version waits up to 2 minutes, then may put itself back
  const RECHECK_AFTER_START_MS = 10_000;
  const REFRESH_EVERY_MS = 10 * 60 * 1000;
  const BUILD_NAMES = {
    'win-x64': 'Windows', 'win-arm64': 'Windows (ARM)',
    'macos-arm64': 'macOS (Apple Silicon)', 'macos-x64': 'macOS (Intel)',
    'linux-x64': 'Linux', 'linux-arm64': 'Linux (ARM)',
  };

  let status = null;
  let info = null;

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---------- the bar under the header ----------

  const dismissKey = (version) => `ivac-update-dismissed-${version}`;

  function renderBar() {
    document.getElementById('updateBar')?.remove();
    const outcome = status?.outcome;
    const latest = status?.available ? status.latest : null;
    if (!outcome && (!latest || sessionStorage.getItem(dismissKey(latest.version)))) return;

    const bar = document.createElement('div');
    bar.id = 'updateBar';
    bar.setAttribute('role', 'status');
    if (outcome) {
      bar.className = `update-bar ${outcome.failed ? 'is-warn' : 'is-ok'}`;
      bar.innerHTML = outcome.failed
        ? `<span><b>The update to ${esc(outcome.to)} did not start.</b> Version ${esc(status.current)} was put back, with your data.</span>`
        : `<span><b>Updated to ${esc(status.current)}.</b> Your settings and data were kept.</span>`;
    } else {
      bar.className = 'update-bar';
      const action = status.canInstall
        ? '<button type="button" class="btn btn-primary btn-sm" data-act="install">Update now</button>'
        : `<a class="btn btn-primary btn-sm" href="${esc(latest.pageUrl || status.releasesPage)}" target="_blank" rel="noopener">Download</a>`;
      bar.innerHTML = `
        <span><b>Version ${esc(latest.version)} is available</b>${latest.prerelease ? ' (test version)' : ''}. You have ${esc(status.current)}.</span>
        ${action}
        <a class="btn btn-ghost btn-sm" href="${esc(latest.pageUrl || status.releasesPage)}" target="_blank" rel="noopener">What's new</a>`;
    }
    bar.insertAdjacentHTML('beforeend', '<button type="button" class="update-bar-close" data-act="close" aria-label="Hide">×</button>');
    bar.addEventListener('click', (e) => {
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'install') install();
      if (act === 'close') {
        if (outcome) api('/api/update/dismiss', 'POST').catch(() => {});
        else sessionStorage.setItem(dismissKey(latest.version), '1');
        bar.remove();
      }
    });
    document.querySelector('main.container')?.prepend(bar); // lines up with the page content
  }

  async function refresh() {
    try {
      status = await api('/api/update/status');
      renderBar();
    } catch {
      // the server is restarting or gone; try again later
    }
  }

  // ---------- installing ----------

  function overlay(html) {
    let el = document.getElementById('updateOverlay');
    if (!el) {
      el = document.createElement('div');
      el.id = 'updateOverlay';
      el.className = 'modal update-overlay';
      el.setAttribute('role', 'alertdialog');
      el.setAttribute('aria-modal', 'true');
      el.innerHTML = '<div class="modal-card update-card"></div>';
      document.body.append(el);
    }
    el.querySelector('.update-card').innerHTML = html;
    return el;
  }

  const progressHtml = (title, text, fraction) => `
    <h3>${esc(title)}</h3>
    <p>${esc(text)}</p>
    <div class="update-progress"><span style="width:${Math.round((fraction || 0) * 100)}%"></span></div>`;

  function showFailure(message) {
    const el = overlay(`<h3>The update did not install</h3><p>${esc(message)}</p><p class="update-hint">Nothing was changed. You can keep using this version.</p>
      <div class="update-actions"><button type="button" class="btn btn-primary btn-sm" data-act="close">Close</button></div>`);
    el.querySelector('[data-act="close"]').onclick = () => el.remove();
  }

  async function waitForRestart(fromVersion, fromPid) {
    const started = Date.now();
    while (Date.now() - started < RESTART_GIVE_UP_MS) {
      await sleep(POLL_RESTART_MS);
      try {
        const health = await api('/api/health');
        // Another process answers: the new version, or the old one put back. Either way, reload.
        if (health.version !== fromVersion || (fromPid && health.pid !== fromPid)) return location.reload();
      } catch {
        // switching: nothing answers for a moment
      }
    }
    overlay('<h3>The app has not come back yet</h3><p>Start Ivac BGD Scanner again, then reload this page.</p>');
  }

  async function install() {
    const target = status?.latest?.version;
    const fromPid = await api('/api/health').then((h) => h.pid, () => null);
    overlay(progressHtml(`Updating to ${target}`, 'Downloading…', 0));
    try {
      await api('/api/update/install', 'POST');
    } catch (err) {
      return showFailure(err.message);
    }
    for (;;) {
      await sleep(POLL_INSTALL_MS);
      let s;
      try {
        s = await api('/api/update/status');
      } catch {
        break; // the server stopped: it is switching versions
      }
      status = s;
      if (s.state === 'failed') return showFailure(s.error || 'Unknown error.');
      if (s.state === 'downloading') overlay(progressHtml(`Updating to ${target}`, `Downloading… ${Math.round(s.progress * 100)}%`, s.progress));
      if (s.state === 'verifying') overlay(progressHtml(`Updating to ${target}`, 'Checking the download…', 1));
      if (s.state === 'restarting') break;
    }
    overlay(progressHtml(`Updating to ${target}`, 'Restarting the app. This page reloads by itself.', 1));
    waitForRestart(status.current, fromPid);
  }

  // ---------- Settings: version, updates, data folder, Quit ----------

  function updateLine(s) {
    if (!s) return 'Checking…';
    if (s.checking) return 'Checking for a new version…';
    if (s.available) return `Version ${s.latest.version} is available.${s.canInstall ? '' : ` ${s.blocker || 'This version has no download for your system yet.'}`}`;
    if (s.checkError) return `Could not check for updates: ${s.checkError}.`;
    if (s.lastChecked) return 'You have the newest version.';
    return s.automatic ? 'Not checked yet.' : 'Automatic checks are off.';
  }

  function quit() {
    api('/api/shutdown', 'POST').catch(() => {});
    document.querySelectorAll('.modal').forEach((m) => m.remove());
    overlay('<h3>Ivac BGD Scanner has stopped</h3><p>You can close this tab. To use the app again, start it again.</p>');
  }

  /** The extra part of the Settings popup (app.js puts it under the primary mark). */
  function settingsSection() {
    const el = document.createElement('div');
    el.className = 'settings-extra';
    const build = BUILD_NAMES[status?.build] || status?.build || '';
    const draw = () => {
      el.innerHTML = `
        <h4>Updates</h4>
        <p class="settings-line">Version <b>${esc(status?.current || info?.version || '')}</b>${build ? ` · ${esc(build)}` : ''}</p>
        <p class="settings-line" data-line>${esc(updateLine(status))}</p>
        <div class="settings-actions">
          <button type="button" class="btn btn-soft btn-sm" data-act="check">Check now</button>
          ${status?.available && status.canInstall ? `<button type="button" class="btn btn-primary btn-sm" data-act="install">Update to ${esc(status.latest.version)}</button>` : ''}
        </div>
        <label class="settings-check"><input type="checkbox" data-setting="updateCheck" ${status?.automatic !== false ? 'checked' : ''}> Check for new versions automatically</label>
        <label class="settings-check"><input type="checkbox" data-setting="betaUpdates" ${status?.beta ? 'checked' : ''}> Include test versions</label>
        <h4>App</h4>
        ${info?.dataDir ? `<p class="settings-line">Data folder: <code>${esc(info.dataDir)}</code></p>` : ''}
        <div class="settings-actions"><button type="button" class="btn btn-soft btn-sm" data-act="quit">Quit Ivac BGD Scanner</button></div>`;
    };
    draw();
    el.addEventListener('click', async (e) => {
      const act = e.target.closest('button[data-act]')?.dataset.act;
      if (act === 'quit') quit();
      if (act === 'install') {
        e.target.closest('.modal')?.remove();
        install();
      }
      if (act === 'check') {
        el.querySelector('[data-line]').textContent = 'Checking for a new version…';
        try {
          status = await api('/api/update/check', 'POST');
        } catch (err) {
          status = { ...status, checkError: err.message };
        }
        draw();
        renderBar();
      }
    });
    el.addEventListener('change', async (e) => {
      const key = e.target.dataset.setting;
      if (!key) return;
      try {
        await api('/api/settings', 'POST', { [key]: e.target.checked });
        status = await api(key === 'betaUpdates' ? '/api/update/check' : '/api/update/status', key === 'betaUpdates' ? 'POST' : 'GET');
        draw();
        renderBar();
      } catch (err) {
        e.target.checked = !e.target.checked;
        el.querySelector('[data-line]').textContent = err.message;
      }
    });
    return el;
  }

  window.IvacUpdates = { settingsSection };

  api('/api/info').then((i) => { info = i; }).catch(() => {});
  refresh();
  setTimeout(refresh, RECHECK_AFTER_START_MS); // the server's first check runs a few seconds after start
  setInterval(refresh, REFRESH_EVERY_MS);
})();
