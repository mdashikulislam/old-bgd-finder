// Throw-away folders for tests, removed when the test finishes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** A new empty folder; `t.after` removes it. */
export function tempDir(t, prefix = 'ivac-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
