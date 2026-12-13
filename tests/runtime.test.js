import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { resolveDataLocation, userDataDir, platformTag, isWritableDir, APP_VERSION, IS_PACKAGED } from '../lib/runtime.js';
import { tempDir } from './helpers/temp.js';

const home = path.join(path.sep, 'home', 'user');

test('development: data in <project>/database, old .cache imported from the project', () => {
  const loc = resolveDataLocation({ env: {}, packaged: false, devRoot: '/proj', home });
  assert.deepEqual(loc, { dataDir: path.join('/proj', 'database'), legacyDir: path.join('/proj', '.cache'), fallback: false });
});

test('BGD_DATA_DIR wins everywhere and never imports .cache', () => {
  for (const packaged of [false, true]) {
    const loc = resolveDataLocation({ env: { BGD_DATA_DIR: '/custom' }, packaged, devRoot: '/proj', home });
    assert.equal(loc.dataDir, path.resolve('/custom'));
    assert.equal(loc.legacyDir, null);
  }
});

test('Windows and Linux builds keep data next to the program when it can be written', () => {
  const loc = resolveDataLocation({ env: {}, packaged: true, platform: 'linux', execPath: '/usb/Ivac/IvacBGDScanner', home, writable: () => true });
  assert.deepEqual(loc, { dataDir: path.join('/usb/Ivac', 'database'), legacyDir: null, fallback: false });
});

test('a read-only program folder falls back to the per-user folder', () => {
  const loc = resolveDataLocation({ env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' }, packaged: true, platform: 'win32', execPath: '/ro/IvacBGDScanner.exe', home, writable: () => false });
  assert.equal(loc.fallback, true);
  assert.equal(loc.dataDir, path.join('C:\\Users\\u\\AppData\\Local', 'IvacBGDScanner'));
});

test('macOS builds always use Application Support (downloaded apps run from a read-only copy)', () => {
  const loc = resolveDataLocation({ env: {}, packaged: true, platform: 'darwin', execPath: '/Applications/X.app/Contents/MacOS/IvacBGDScanner', home, writable: () => true });
  assert.equal(loc.dataDir, path.join(home, 'Library', 'Application Support', 'IvacBGDScanner'));
});

test('per-user folders follow each system\'s convention', () => {
  assert.equal(userDataDir({ platform: 'linux', env: {}, home }), path.join(home, '.local', 'share', 'ivac-bgd-scanner'));
  assert.equal(userDataDir({ platform: 'linux', env: { XDG_DATA_HOME: '/xdg' }, home }), path.join('/xdg', 'ivac-bgd-scanner'));
  assert.equal(userDataDir({ platform: 'win32', env: {}, home }), path.join(home, 'AppData', 'Local', 'IvacBGDScanner'));
});

test('download names per system', () => {
  assert.equal(platformTag('win32', 'x64'), 'win-x64');
  assert.equal(platformTag('darwin', 'arm64'), 'macos-arm64');
  assert.equal(platformTag('linux', 'x64'), 'linux-x64');
});

test('writable folder check', (t) => {
  const dir = tempDir(t);
  assert.equal(isWritableDir(path.join(dir, 'new')), true);
});

test('development reads the version from package.json', () => {
  assert.equal(IS_PACKAGED, false);
  assert.match(APP_VERSION, /^\d+\.\d+\.\d+/);
});
