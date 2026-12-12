// Where the app runs from and where it keeps its data, both in development
// (`node server.js`) and in a packaged build (one program file made with Node's
// single executable application feature, see scripts/build.mjs).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sea = process.getBuiltinModule('node:sea');

/** True inside a packaged build (IvacBGDScanner.exe / .app / Linux program). */
export const IS_PACKAGED = Boolean(sea?.isSea?.());

/** The project folder in development; null in a packaged build (there is none). */
export const DEV_ROOT = import.meta.url ? path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..') : null;

/* global __APP_VERSION__ -- replaced with the package.json version by scripts/build.mjs */
export const APP_VERSION = typeof __APP_VERSION__ === 'string'
  ? __APP_VERSION__
  : JSON.parse(fs.readFileSync(path.join(DEV_ROOT, 'package.json'), 'utf8')).version;

export const APP_ID = 'ivac-bgd-scanner';
export const APP_NAME = 'Ivac BGD Scanner';
const FOLDER_NAME = 'IvacBGDScanner';

/** A file embedded in the packaged build, or null when it is missing (or in development). */
export function readAsset(key, encoding) {
  if (!IS_PACKAGED) return null;
  try {
    return encoding ? sea.getAsset(key, encoding) : Buffer.from(sea.getAsset(key));
  } catch {
    return null;
  }
}

/** The folder of the running program file in a packaged build. */
export function programDir(execPath = process.execPath) {
  return path.dirname(execPath);
}

/** Per-user data folder used when the program's own folder cannot be written. */
export function userDataDir({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), FOLDER_NAME);
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', FOLDER_NAME);
  return path.join(env.XDG_DATA_HOME || path.join(home, '.local', 'share'), APP_ID);
}

/** True when files can be created in `dir` (it is created if missing). */
export function isWritableDir(dir) {
  const probe = path.join(dir, `.write-test-${process.pid}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, '');
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Decides where the database lives.
 * - BGD_DATA_DIR wins (tests, previews).
 * - Development: <project>/database, plus the old .cache folder to import from.
 * - macOS build: ~/Library/Application Support/IvacBGDScanner. macOS runs a
 *   freshly downloaded app from a hidden read-only copy, so "next to the app" is
 *   not a stable place there.
 * - Windows / Linux build: a "database" folder next to the program, so the whole
 *   folder is portable; the per-user folder when that one cannot be written.
 * @returns {{ dataDir: string, legacyDir: string | null, fallback: boolean }}
 */
export function resolveDataLocation({
  env = process.env,
  packaged = IS_PACKAGED,
  platform = process.platform,
  devRoot = DEV_ROOT,
  execPath = process.execPath,
  home = os.homedir(),
  writable = isWritableDir,
} = {}) {
  if (env.BGD_DATA_DIR) return { dataDir: path.resolve(env.BGD_DATA_DIR), legacyDir: null, fallback: false };
  if (!packaged) return { dataDir: path.join(devRoot, 'database'), legacyDir: path.join(devRoot, '.cache'), fallback: false };
  const perUser = userDataDir({ platform, env, home });
  if (platform === 'darwin') return { dataDir: perUser, legacyDir: null, fallback: false };
  const portable = path.join(programDir(execPath), 'database');
  if (writable(portable)) return { dataDir: portable, legacyDir: null, fallback: false };
  return { dataDir: perUser, legacyDir: null, fallback: true };
}

/** "win-x64", "macos-arm64", "linux-x64": the name part of this system's download. */
export function platformTag(platform = process.platform, arch = process.arch) {
  const os = { win32: 'win', darwin: 'macos', linux: 'linux' }[platform] || platform;
  return `${os}-${arch}`;
}
