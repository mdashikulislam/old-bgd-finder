// Asks GitHub Releases whether a newer version exists.

import semver from 'semver';
import { DOWNLOAD_PREFIX, RELEASES_API, RELEASES_PAGE, RELEASE_REPO, SUMS_FILE, SIGNATURE_FILE, programAssetName } from './config.js';

const CHECK_TIMEOUT_MS = 15_000;
const NOTES_MAX_LENGTH = 4000;

const PAGE_PREFIX = `https://github.com/${RELEASE_REPO}/releases/`;

/** Only this project's own GitHub release downloads are fetched (the signature is still checked). */
const isReleaseDownload = (url) => typeof url === 'string' && url.startsWith(DOWNLOAD_PREFIX);
const releasePage = (url) => (typeof url === 'string' && url.startsWith(PAGE_PREFIX) ? url : RELEASES_PAGE);

/**
 * The newest release that is newer than `current`, or null.
 * Drafts are skipped; test versions (pre-releases) only count with `beta`.
 * @param {object[]} releases GitHub API release objects
 * @param {{ current: string, beta: boolean, build: string }} options
 */
export function pickUpdate(releases, { current, beta, build }) {
  const candidates = (Array.isArray(releases) ? releases : [])
    .filter((r) => r && !r.draft && (beta || !r.prerelease))
    .map((r) => ({ release: r, version: semver.valid(semver.clean(String(r.tag_name || ''))) }))
    .filter(({ version }) => version && semver.gt(version, current, { includePrerelease: true }))
    .sort((a, b) => semver.rcompare(a.version, b.version));
  if (!candidates.length) return null;
  const { release, version } = candidates[0];
  const asset = (name) => (Array.isArray(release.assets) ? release.assets : []).find((a) => a?.name === name && isReleaseDownload(a.browser_download_url)) || null;
  const program = asset(programAssetName(build));
  const sums = asset(SUMS_FILE);
  const signature = asset(SIGNATURE_FILE);
  return {
    version,
    tag: release.tag_name,
    prerelease: Boolean(release.prerelease),
    publishedAt: release.published_at || null,
    notes: String(release.body || '').slice(0, NOTES_MAX_LENGTH),
    pageUrl: releasePage(release.html_url),
    // What the updater needs; missing when this release has no build for this system.
    files: program && sums && signature
      ? { program: { name: program.name, url: program.browser_download_url, size: Number.isSafeInteger(program.size) ? program.size : 0 }, sumsUrl: sums.browser_download_url, signatureUrl: signature.browser_download_url }
      : null,
  };
}

/**
 * Fetches the release list. Throws with a short reason when GitHub cannot be reached.
 * Sends nothing about the user: only a generic app name and version.
 */
export async function fetchReleases({ version, fetchImpl = fetch }) {
  const res = await fetchImpl(RELEASES_API, {
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': `IvacBGDScanner/${version}`,
      'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  if (res.status === 403 || res.status === 429) throw new Error('GitHub asked to wait a while (rate limit)');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}
