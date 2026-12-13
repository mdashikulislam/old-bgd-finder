import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickUpdate, fetchReleases } from '../lib/update/check.js';
import { programAssetName, RELEASE_REPO, RELEASES_PAGE } from '../lib/update/config.js';

const DL = `https://github.com/${RELEASE_REPO}/releases/download`;
const PAGE = `https://github.com/${RELEASE_REPO}/releases/tag`;

const assets = (tag) => [
  { name: programAssetName(tag), browser_download_url: `${DL}/v1/${programAssetName(tag)}`, size: 100 },
  { name: 'SHA256SUMS.txt', browser_download_url: `${DL}/v1/SHA256SUMS.txt` },
  { name: 'SHA256SUMS.txt.sig', browser_download_url: `${DL}/v1/SHA256SUMS.txt.sig` },
];
const release = (tag_name, extra = {}) => ({ tag_name, draft: false, prerelease: false, html_url: `${PAGE}/${tag_name}`, body: 'notes', assets: assets('win-x64'), ...extra });

test('picks the newest newer stable release', () => {
  const list = [release('v1.0.0'), release('v1.2.0'), release('v1.1.0'), release('v2.0.0-beta.1', { prerelease: true })];
  const up = pickUpdate(list, { current: '1.0.0', beta: false, build: 'win-x64' });
  assert.equal(up.version, '1.2.0');
  assert.equal(up.files.program.name, 'IvacBGDScanner-win-x64.exe');
  assert.equal(up.pageUrl, `${PAGE}/v1.2.0`);
});

test('test versions count only when asked for', () => {
  const list = [release('v1.1.0'), release('v1.2.0-beta.2', { prerelease: true })];
  assert.equal(pickUpdate(list, { current: '1.1.0', beta: false, build: 'win-x64' }), null);
  assert.equal(pickUpdate(list, { current: '1.1.0', beta: true, build: 'win-x64' }).version, '1.2.0-beta.2');
  assert.equal(pickUpdate([release('v1.2.0-beta.3', { prerelease: true })], { current: '1.2.0-beta.2', beta: true, build: 'win-x64' }).version, '1.2.0-beta.3');
});

test('a stable release beats the test versions before it', () => {
  const list = [release('v1.2.0'), release('v1.2.0-beta.3', { prerelease: true })];
  assert.equal(pickUpdate(list, { current: '1.2.0-beta.3', beta: true, build: 'win-x64' }).version, '1.2.0');
});

test('drafts, junk tags and older versions are ignored', () => {
  const list = [release('v9.0.0', { draft: true }), release('nightly'), release('v0.9.0'), null, release('v1.0.0')];
  assert.equal(pickUpdate(list, { current: '1.0.0', beta: true, build: 'win-x64' }), null);
  assert.equal(pickUpdate('not a list', { current: '1.0.0', beta: true, build: 'win-x64' }), null);
});

test('a release without this system\'s program can be shown but not installed', () => {
  const up = pickUpdate([release('v1.1.0')], { current: '1.0.0', beta: false, build: 'linux-x64' });
  assert.equal(up.version, '1.1.0');
  assert.equal(up.files, null);
});

test('program file names per system', () => {
  assert.equal(programAssetName('win-x64'), 'IvacBGDScanner-win-x64.exe');
  assert.equal(programAssetName('macos-arm64'), 'IvacBGDScanner-macos-arm64');
  assert.equal(programAssetName('linux-x64'), 'IvacBGDScanner-linux-x64');
});

test('the check sends only a generic app name and version', async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return { ok: true, status: 200, json: async () => [] };
  };
  assert.deepEqual(await fetchReleases({ version: '1.0.0', fetchImpl }), []);
  assert.match(seen.url, /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/releases/);
  assert.equal(seen.opts.headers['User-Agent'], 'IvacBGDScanner/1.0.0');
});

test('rate limits and errors become short reasons', async () => {
  const answer = (status) => async () => ({ ok: false, status });
  await assert.rejects(fetchReleases({ version: '1', fetchImpl: answer(403) }), /rate limit/);
  await assert.rejects(fetchReleases({ version: '1', fetchImpl: answer(500) }), /500/);
});

test('downloads and pages outside this project\'s releases are ignored', () => {
  const evil = release('v2.0.0', {
    html_url: 'javascript:alert(1)',
    assets: [
      { name: programAssetName('win-x64'), browser_download_url: 'https://evil.example/p.exe', size: 1 },
      { name: 'SHA256SUMS.txt', browser_download_url: `${DL}/v2/SHA256SUMS.txt` },
      { name: 'SHA256SUMS.txt.sig', browser_download_url: `${DL}/v2/SHA256SUMS.txt.sig` },
    ],
  });
  const up = pickUpdate([evil], { current: '1.0.0', beta: false, build: 'win-x64' });
  assert.equal(up.files, null);
  assert.equal(up.pageUrl, RELEASES_PAGE);
});
