// Where releases come from and how their files are named.

/** The GitHub repository whose Releases page holds the downloads. */
export const RELEASE_REPO = 'mdashikulislam/old-bgd-finder';

/**
 * Update tests only (scripts/update-e2e.mjs): a release server on this computer
 * and a throw-away signing key. Ignored unless the address is http://127.0.0.1:<port>.
 */
const TEST_SOURCE = /^http:\/\/127\.0\.0\.1:\d{2,5}$/.test(process.env.BGD_UPDATE_TEST_SOURCE || '') ? process.env.BGD_UPDATE_TEST_SOURCE : null;
const TEST_KEY = TEST_SOURCE ? process.env.BGD_UPDATE_TEST_KEY || null : null;

export const RELEASES_API = TEST_SOURCE ? `${TEST_SOURCE}/releases` : `https://api.github.com/repos/${RELEASE_REPO}/releases?per_page=20`;
export const RELEASES_PAGE = `https://github.com/${RELEASE_REPO}/releases`;
/** Only files under this address are downloaded. */
export const DOWNLOAD_PREFIX = TEST_SOURCE ? `${TEST_SOURCE}/download/` : `https://github.com/${RELEASE_REPO}/releases/download/`;

/** The checksum list attached to every release, and its signature. */
export const SUMS_FILE = 'SHA256SUMS.txt';
export const SIGNATURE_FILE = 'SHA256SUMS.txt.sig';

/**
 * Public half of the key that signs SHA256SUMS.txt (ed25519). The private half is
 * only in the GitHub secret UPDATE_SIGNING_KEY (and the owner's offline backup).
 * A download whose checksum list is not signed by this key is never installed.
 */
export const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAuhwoWoW6dQHIi5HgjzSKj82mCX/1FxsvoGO1x38dc7o=
-----END PUBLIC KEY-----
`;
export const UPDATE_PUBLIC_KEY = TEST_KEY || RELEASE_PUBLIC_KEY;

/**
 * The bare program file the updater downloads for a build ("win-x64" etc.).
 * People downloading by hand use the .zip / .tar.gz next to it.
 */
export function programAssetName(build) {
  return build.startsWith('win-') ? `IvacBGDScanner-${build}.exe` : `IvacBGDScanner-${build}`;
}
