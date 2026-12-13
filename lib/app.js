// Builds the web app: request checks first, then the API, then the page files.

import express from 'express';
import { hostGuard, originGuard, securityHeaders } from './http/guards.js';
import { systemRoutes } from './routes/system.js';
import { fileRoutes } from './routes/files.js';
import { scanRoutes } from './routes/scans.js';
import { editRoutes } from './routes/edits.js';
import { settingsRoutes } from './routes/settings.js';
import { staticFiles } from './static-files.js';

/**
 * @param {object} options
 * @param {object} options.db the repository from lib/db.js
 * @param {{ dataDir: string, fallback: boolean }} options.location where the data lives
 * @param {() => void} options.stop stops the app (Quit button)
 * @param {(state: object) => express.Router} [options.updates] makes the update routes (they need to know when a scan runs)
 * @param {typeof fetch} [options.fetchImpl] for the slot-date download (tests)
 */
export function createApp({ db, location, stop, updates, fetchImpl = fetch }) {
  // What the routes share: one scan at a time, and the files the scans found.
  const state = { scanRunning: false, knownFiles: new Set() };
  const app = express();
  app.disable('x-powered-by');
  app.use(hostGuard);
  app.use(securityHeaders);
  app.use(originGuard);
  app.use(express.json());
  app.use(systemRoutes({ location, stop }));
  if (updates) app.use(updates(state));
  app.use(fileRoutes(state));
  app.use(scanRoutes(state));
  app.use(editRoutes(state, db));
  app.use(settingsRoutes(db, { fetchImpl }));
  app.use(staticFiles());
  return { app, state };
}
