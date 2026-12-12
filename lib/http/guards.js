// Request checks that keep other websites away from the app.
//
// The server only listens on 127.0.0.1, but a web page open in the same browser
// can still try to reach it: directly (a cross-site request) or by pointing its
// own domain name at 127.0.0.1 ("DNS rebinding"). These checks refuse both.

const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** "localhost:4321" -> "localhost"; "[::1]:4321" -> "[::1]". */
export function hostnameOf(hostHeader) {
  return String(hostHeader || '').trim().toLowerCase().replace(/:\d+$/, '');
}

/** Refuses requests whose Host header is not this computer (DNS rebinding). */
export function hostGuard(req, res, next) {
  if (LOCAL_HOSTNAMES.has(hostnameOf(req.headers.host))) return next();
  res.status(421).type('text/plain').send('This app only answers on localhost.');
}

/** True when a request was sent by a page from another website. */
export function isCrossSite(req) {
  // Browsers say where a request came from; "same-site" includes other ports of
  // localhost, i.e. other local web apps, so only the app itself and typed
  // addresses / bookmarks ("none") count as ours.
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return true;
  const origin = req.headers.origin;
  if (!origin || origin === 'null') return Boolean(origin); // "null": sandboxed frame or file:// page
  try {
    return new URL(origin).host.toLowerCase() !== String(req.headers.host || '').toLowerCase();
  } catch {
    return true;
  }
}

/**
 * Refuses API calls from other websites: every POST, and every GET of the API
 * (reading folders, files and settings). Opening the app's page itself from a
 * link elsewhere stays allowed.
 */
export function originGuard(req, res, next) {
  const isApi = req.path.startsWith('/api/') || req.path === '/boot.js';
  if ((isApi || !SAFE_METHODS.has(req.method)) && isCrossSite(req)) {
    return res.status(403).json({ error: 'Requests from other websites are not allowed.' });
  }
  next();
}

// The page's own rules for the browser: only this app's scripts run, nothing
// else may show the app inside a frame (clickjacking), fonts come from Google Fonts.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "object-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join('; ');

/** Security headers on every answer. The PDF preview itself gets no CSP (the browser's PDF viewer runs inside it). */
export function securityHeaders(req, res, next) {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
  if (req.path !== '/api/file') res.set('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  next();
}
