// Folder paths typed, pasted or picked by the user.

import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IS_WIN = process.platform === 'win32';

/** Normalise a user-typed or pasted folder path for the current OS. */
export function cleanPath(input) {
  let p = String(input || '').trim();
  p = p.replace(/^["']+|["']+$/g, '').trim(); // Windows "Copy as path" wraps in quotes
  if (/^file:\/\//i.test(p)) {
    p = filePathFromUrl(p);
  }
  if (!IS_WIN) p = p.replace(/\\ /g, ' '); // dragged from a POSIX terminal: "My\ Folder"
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
  if (!p) return '';
  if (IS_WIN && /^[a-zA-Z]:$/.test(p)) p += '\\'; // "D:" alone means the drive root, not its cwd
  return path.resolve(p);
}

/** "file:///…" to a path. Windows refuses URLs without a drive letter, so use their decoded path. */
function filePathFromUrl(url) {
  try {
    return fileURLToPath(url);
  } catch {
    try { return decodeURIComponent(new URL(url).pathname); } catch { return url; }
  }
}

/** The Windows drive roots that exist ("C:\\", "D:\\", ...). */
export async function listDrives() {
  const letters = 'CDEFGHIJKLMNOPQRSTUVWXYZAB'.split('');
  const found = await Promise.all(letters.map(async (l) => {
    const root = `${l}:\\`;
    const st = await fsp.stat(root).catch(() => null);
    return st?.isDirectory() ? root : null;
  }));
  return found.filter(Boolean).sort();
}

export async function assertDir(p) {
  const st = await fsp.stat(p).catch(() => null);
  if (!st || !st.isDirectory()) throw new Error(`Folder not found: ${p}`);
}
