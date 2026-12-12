import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostGuard, originGuard, isCrossSite, hostnameOf } from '../lib/http/guards.js';

function run(guard, req) {
  let status = null;
  let passed = false;
  const res = { status(code) { status = code; return this; }, type() { return this; }, send() { return this; }, json() { return this; } };
  guard({ method: 'GET', path: '/', headers: {}, ...req }, res, () => { passed = true; });
  return passed ? 'next' : status;
}

test('host names are read without the port', () => {
  assert.equal(hostnameOf('LocalHost:4321'), 'localhost');
  assert.equal(hostnameOf('[::1]:4321'), '[::1]');
});

test('only this computer\'s names pass the Host check (DNS rebinding)', () => {
  for (const host of ['localhost:4321', '127.0.0.1:4321', '[::1]:4321']) assert.equal(run(hostGuard, { headers: { host } }), 'next', host);
  for (const host of ['evil.example', 'evil.example:4321', '192.168.1.5:4321', '']) assert.equal(run(hostGuard, { headers: { host } }), 421, host);
});

test('requests from the app itself or typed addresses are not cross-site', () => {
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321' } }), false);
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321', 'sec-fetch-site': 'same-origin', origin: 'http://localhost:4321' } }), false);
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321', 'sec-fetch-site': 'none' } }), false);
});

test('other websites, other local apps and sandboxed pages are cross-site', () => {
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321', 'sec-fetch-site': 'cross-site' } }), true);
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321', 'sec-fetch-site': 'same-site' } }), true);
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321', origin: 'http://localhost:3000' } }), true);
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321', origin: 'null' } }), true);
  assert.equal(isCrossSite({ headers: { host: 'localhost:4321', origin: 'not a url' } }), true);
});

test('the API refuses other websites; opening the page from a link is allowed', () => {
  const evil = { host: 'localhost:4321', 'sec-fetch-site': 'cross-site', origin: 'http://evil.example' };
  assert.equal(run(originGuard, { path: '/api/browse', headers: evil }), 403);
  assert.equal(run(originGuard, { path: '/boot.js', headers: evil }), 403);
  assert.equal(run(originGuard, { method: 'POST', path: '/anything', headers: evil }), 403);
  assert.equal(run(originGuard, { path: '/', headers: { host: 'localhost:4321', 'sec-fetch-site': 'cross-site' } }), 'next');
  assert.equal(run(originGuard, { method: 'POST', path: '/api/settings', headers: { host: 'localhost:4321', origin: 'http://localhost:4321' } }), 'next');
});
