// Choosing folders, and opening or showing the PDFs a scan found.

import express from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { cleanPath, listDrives, assertDir, IS_WIN } from '../paths.js';

const PICKER_TIMEOUT_MS = 10 * 60 * 1000;
const PICKER_TITLE_MAX = 80;
const TITLE_VAR = 'IVAC_PICKER_TITLE';

/**
 * Opens the system's own "choose folder" window. Resolves the path, or null when cancelled.
 * The title is passed as an argument (osascript, zenity, kdialog) or an
 * environment variable (PowerShell), never inside script text, so no title can
 * change what the script does.
 */
function nativePicker(rawTitle) {
  const title = String(rawTitle).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, PICKER_TITLE_MAX);
  return new Promise((resolve, reject) => {
    let cmd, args;
    if (process.platform === 'darwin') {
      cmd = 'osascript';
      args = ['-e', 'on run argv', '-e', 'POSIX path of (choose folder with prompt (item 1 of argv))', '-e', 'end run', title];
    } else if (process.platform === 'win32') {
      cmd = 'powershell.exe';
      args = ['-NoProfile', '-STA', '-Command',
        `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;` +
        `Add-Type -AssemblyName System.Windows.Forms;` +
        `$d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = $env:${TITLE_VAR};` +
        `$f = New-Object System.Windows.Forms.Form -Property @{TopMost=$true};` +
        `if ($d.ShowDialog($f) -eq 'OK') { $d.SelectedPath }`];
    } else {
      cmd = 'zenity';
      args = ['--file-selection', '--directory', `--title=${title}`];
    }
    const env = { ...process.env, [TITLE_VAR]: title };
    const run = (cmd, args, onMissing) => execFile(cmd, args, { timeout: PICKER_TIMEOUT_MS, env }, (err, stdout, stderr) => {
      if (err?.code === 'ENOENT' && onMissing) return onMissing();
      const out = stdout.trim();
      if (out) return resolve(out.length > 1 ? out.replace(/[/\\]$/, '') : out);
      // User cancelled (osascript -128 / zenity exit 1 / empty powershell output)
      if (!err || /-128|User canceled/i.test(stderr) || err.code === 1) return resolve(null);
      reject(err);
    });
    // Linux: zenity (GNOME) first, kdialog (KDE) as a fallback; otherwise the in-app browser is used.
    const kdialog = () => run('kdialog', ['--getexistingdirectory', os.homedir(), '--title', title]);
    run(cmd, args, cmd === 'zenity' ? kdialog : null);
  });
}

async function browse(req, res) {
  try {
    const raw = String(req.query.path ?? '');
    // Windows: an empty path after going "up" from a drive root lists the drives ("This PC").
    if (IS_WIN && raw === '' && req.query.drives === '1') {
      const drives = await listDrives();
      return res.json({ path: '', label: 'This PC', parent: null, dirs: drives.map((d) => ({ name: d, path: d })), pdfCount: 0 });
    }
    const dir = cleanPath(raw) || os.homedir();
    await assertDir(dir);
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
      .map((name) => ({ name, path: path.join(dir, name) }));
    const pdfCount = entries.filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.pdf')).length;
    const parentDir = path.dirname(dir);
    const atRoot = parentDir === dir;
    // At a Windows drive root, "up" goes to the drive list (parent = '').
    const parent = atRoot ? (IS_WIN ? '' : null) : parentDir;
    res.json({ path: dir, label: dir, parent, dirs, pdfCount });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
}

/**
 * Only files that were part of a scan in this run may be served, revealed or
 * edited (a restart forgets them: scan again first).
 * @param {Set<string>} knownFiles
 */
export function knownPathOf(knownFiles) {
  return (p) => {
    const abs = path.resolve(String(p || ''));
    if (!knownFiles.has(abs)) throw Object.assign(new Error('Unknown file'), { status: 403 });
    return abs;
  };
}

/** @param {{ knownFiles: Set<string> }} state */
export function fileRoutes(state) {
  const router = express.Router();
  const knownPath = knownPathOf(state.knownFiles);

  router.post('/api/pick-folder', async (req, res) => {
    try {
      const picked = await nativePicker(String(req.body?.title || 'Select a folder'));
      res.json(picked ? { path: picked } : { cancelled: true });
    } catch {
      res.json({ unsupported: true });
    }
  });

  router.get('/api/browse', browse);

  router.get('/api/file', (req, res) => {
    try {
      const file = knownPath(req.query.path);
      res.type('application/pdf');
      res.set('Cache-Control', 'no-store'); // the file may be edited in place
      res.set('Content-Disposition', `inline; filename="${encodeURIComponent(path.basename(file))}"`);
      fs.createReadStream(file).on('error', () => res.status(404).end()).pipe(res);
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  router.post('/api/reveal', (req, res) => {
    try {
      const file = knownPath(req.body?.path);
      const open = req.body?.open;
      let cmd, args;
      if (process.platform === 'darwin') [cmd, args] = ['open', open ? [file] : ['-R', file]];
      else if (process.platform === 'win32') [cmd, args] = ['explorer.exe', open ? [file] : ['/select,', file]];
      else [cmd, args] = ['xdg-open', [open ? file : path.dirname(file)]];
      spawn(cmd, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
      res.json({ ok: true });
    } catch (err) {
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  return router;
}
