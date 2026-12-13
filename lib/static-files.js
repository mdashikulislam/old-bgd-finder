// Serves the page (public/): from the folder in development, from the files
// embedded in the program in a packaged build.

import express from 'express';
import path from 'node:path';
import { IS_PACKAGED, DEV_ROOT, readAsset } from './runtime.js';

/** @param {{ packaged?: boolean, read?: (key: string) => Buffer | null }} [options] for tests */
export function staticFiles({ packaged = IS_PACKAGED, read = readAsset } = {}) {
  if (!packaged) return express.static(path.join(DEV_ROOT, 'public'));
  const cache = new Map();
  return (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    let rel;
    try {
      rel = decodeURIComponent(req.path);
    } catch {
      return next();
    }
    if (rel.endsWith('/')) rel += 'index.html';
    if (rel.includes('..') || rel.includes('\\')) return next();
    const key = `public${rel}`;
    if (!cache.has(key)) cache.set(key, read(key));
    const body = cache.get(key);
    if (!body) return next();
    res.type(path.extname(rel) || 'html');
    res.set('Cache-Control', 'no-cache');
    res.send(body);
  };
}
