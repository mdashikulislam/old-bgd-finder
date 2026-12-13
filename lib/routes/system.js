// The app itself: version, health check, and Quit.

import express from 'express';
import os from 'node:os';
import { RULES } from '../matcher.js';
import { SEARCH_FIELDS } from '../search.js';
import { DUP_FIELDS, KEY_LABELS } from '../duplicates.js';
import { APP_ID, APP_VERSION, IS_PACKAGED, platformTag } from '../runtime.js';

const QUIT_DELAY_MS = 150; // lets the reply reach the page first

/**
 * @param {{ location: { dataDir: string, fallback: boolean }, stop: () => void }} system
 */
export function systemRoutes({ location, stop }) {
  const router = express.Router();

  // Used by a second copy of the app (to find this one) and by the page while an update restarts the app.
  router.get('/api/health', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ app: APP_ID, version: APP_VERSION, pid: process.pid });
  });

  router.get('/api/info', (_req, res) => {
    res.json({
      platform: process.platform,
      home: os.homedir(),
      version: APP_VERSION,
      packaged: IS_PACKAGED,
      build: platformTag(),
      dataDir: location.dataDir,
      dataFallback: location.fallback,
      rules: Object.entries(RULES).map(([key, r]) => ({ key, ...r })),
      searchFields: Object.entries(SEARCH_FIELDS).map(([key, f]) => ({ key, label: f.label })),
      dupFields: Object.entries(DUP_FIELDS).map(([key, f]) => ({ key, label: f.label })),
      dupKeyLabels: KEY_LABELS,
    });
  });

  // The Quit button: a packaged app started by a double-click may have no window to close.
  router.post('/api/shutdown', (_req, res) => {
    res.json({ ok: true });
    setTimeout(() => stop(), QUIT_DELAY_MS);
  });

  return router;
}
