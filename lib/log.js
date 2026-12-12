// Messages for the console window and, once the data folder is known, a daily log
// file in <data>/logs (kept 14 days). A packaged app started by a double-click on
// macOS or Linux has no console, so the file is where its messages end up.

import fs from 'node:fs';
import path from 'node:path';

const KEEP_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
let logDir = null;

const today = () => new Date().toISOString().slice(0, 10);

function toFile(level, text) {
  if (!logDir) return;
  try {
    fs.appendFileSync(path.join(logDir, `app-${today()}.log`), `${new Date().toISOString()} ${level} ${text}\n`);
  } catch {
    logDir = null; // the folder went away or became read-only: keep going with the console only
  }
}

function describe(err) {
  if (!err) return '';
  return err instanceof Error ? ` ${err.stack || err.message}` : ` ${String(err)}`;
}

export const log = {
  info(text) {
    console.log(text);
    toFile('INFO', text.trim());
  },
  warn(text) {
    console.warn(text);
    toFile('WARN', text.trim());
  },
  error(text, err) {
    console.error(text, err ?? '');
    toFile('ERROR', `${text.trim()}${describe(err)}`);
  },
};

/** Starts writing to <dataDir>/logs and removes log files older than 14 days. */
export function startLogFile(dataDir) {
  const dir = path.join(dataDir, 'logs');
  try {
    fs.mkdirSync(dir, { recursive: true });
    const cutoff = Date.now() - KEEP_DAYS * DAY_MS;
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name);
      if (/^app-\d{4}-\d{2}-\d{2}\.log$/.test(name) && fs.statSync(file).mtimeMs < cutoff) fs.rmSync(file, { force: true });
    }
    logDir = dir;
  } catch (err) {
    console.warn(`  ! Could not write log files in ${dir}: ${err.message}`);
  }
}
