/**
 * test/server.test.js
 *
 * Unit and integration tests for the local development server.
 * Run with:  node --test test/
 */

'use strict';

const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Send an HTTP POST to the local server and return { status, body }.
 * @param {object} opts
 * @param {number}  opts.port
 * @param {string}  [opts.path='/upload']
 * @param {string}  [opts.method='POST']
 * @param {object}  [opts.headers]
 * @param {string}  [opts.body]
 */
function request({ port, path = '/upload', method = 'POST', headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const payload = body ?? '';
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => { data += chunk; });
        res.on('end', () => {
          let parsed;
          try { parsed = JSON.parse(data); } catch { parsed = data; }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

const { sha256Hex, isRateLimited, createServer } = require('../local/server');

// ─── sha256Hex unit tests ─────────────────────────────────────────────────────

describe('sha256Hex', () => {

  it('produces a 64-character lowercase hex string', () => {
    const hash = sha256Hex('hello');
    assert.equal(hash.length, 64);
    assert.match(hash, /^[0-9a-f]{64}$/);
  });

  it('is deterministic', () => {
    assert.equal(sha256Hex('netlab'), sha256Hex('netlab'));
  });

  it('produces different hashes for different inputs', () => {
    assert.notEqual(sha256Hex('a'), sha256Hex('b'));
  });

  it('known value: SHA-256("") starts with e3b0c44298fc1c14', () => {
    assert.ok(sha256Hex('').startsWith('e3b0c44298fc1c14'));
  });
});

// ─── isRateLimited unit tests ─────────────────────────────────────────────────

describe('isRateLimited', () => {
  // isRateLimited is imported from the top-level require above.

  it('allows the first request from a new IP', () => {
    const ip = `test-${Date.now()}-1`;
    assert.equal(isRateLimited(ip), false);
  });

  it('blocks after exceeding RATE_LIMIT_MAX (60) requests', () => {
    const ip = `test-${Date.now()}-2`;
    // Make 60 allowed requests.
    for (let i = 0; i < 60; i++) {
      assert.equal(isRateLimited(ip), false, `request ${i + 1} should be allowed`);
    }
    // The 61st should be blocked.
    assert.equal(isRateLimited(ip), true, '61st request should be rate-limited');
  });
});

// ─── HTTP integration tests ───────────────────────────────────────────────────

describe('HTTP server', () => {
  let server;
  let port;

  // Stub store function: records the last call and optionally throws.
  let storeStub = { calls: [], shouldThrow: false };

  async function stubStore(filename, jsonContent) {
    storeStub.calls.push({ filename, jsonContent });
    if (storeStub.shouldThrow) {
      throw new Error('Simulated store failure');
    }
  }

  before((_, done) => {
    server = createServer(stubStore);
    // Port 0 asks the OS to assign an available port.
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      done();
    });
  });

  beforeEach(() => {
    storeStub.calls = [];
    storeStub.shouldThrow = false;
  });

  after((_, done) => {
    // closeAllConnections() ensures keep-alive connections are closed.
    server.closeAllConnections?.();
    server.close(done);
  });

  it('returns 404 for unknown paths', async () => {
    const r = await request({ port, path: '/unknown' });
    assert.equal(r.status, 404);
  });

  it('returns 405 for GET /upload', async () => {
    const r = await request({ port, method: 'GET', body: '' });
    assert.equal(r.status, 405);
  });

  it('returns 415 when Content-Type is not application/json', async () => {
    const r = await request({
      port,
      headers: { 'Content-Type': 'text/plain', 'Content-Length': '2' },
      body: '{}',
    });
    assert.equal(r.status, 415);
  });

  it('returns 400 for invalid JSON', async () => {
    const r = await request({ port, body: 'not-json' });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Invalid JSON/i);
  });

  it('returns 400 when _id is missing', async () => {
    const r = await request({ port, body: JSON.stringify({ foo: 'bar' }) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /_id/);
  });

  it('returns 400 when _id is empty string', async () => {
    const r = await request({ port, body: JSON.stringify({ _id: '' }) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /_id/);
  });

  it('returns 400 when _id is not a string', async () => {
    const r = await request({ port, body: JSON.stringify({ _id: 42 }) });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /_id/);
  });

  it('returns 400 when body is a JSON array', async () => {
    const r = await request({ port, body: JSON.stringify([1, 2, 3]) });
    assert.equal(r.status, 400);
  });

  it('returns 413 when Content-Length exceeds the limit', async () => {
    const r = await request({
      port,
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(200 * 1024) },
      body: JSON.stringify({ _id: 'x' }),
    });
    assert.equal(r.status, 413);
  });

  it('returns 500 when the store function throws', async () => {
    storeStub.shouldThrow = true;
    const r = await request({ port, body: JSON.stringify({ _id: 'test-id', data: 'value' }) });
    assert.equal(r.status, 500);
    assert.match(r.body.error, /Failed to store data/i);
  });

  it('returns 200 and correct file name on success', async () => {
    const r = await request({ port, body: JSON.stringify({ _id: 'my-test-id', version: '1.0' }) });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    // SHA-256("my-test-id") first 16 hex chars
    const expectedHash = sha256Hex('my-test-id').substring(0, 16);
    assert.equal(r.body.file, `${expectedHash}.json`);
  });

  it('stores the document without the _id field', async () => {
    await request({ port, body: JSON.stringify({ _id: 'strip-me', key: 'value' }) });
    assert.equal(storeStub.calls.length, 1);
    const stored = JSON.parse(storeStub.calls[0].jsonContent);
    assert.ok(!Object.prototype.hasOwnProperty.call(stored, '_id'), '_id should be stripped');
    assert.equal(stored.key, 'value');
  });

  it('uses a 16-char hex filename derived from SHA-256 of _id', async () => {
    await request({ port, body: JSON.stringify({ _id: 'hash-me' }) });
    assert.equal(storeStub.calls.length, 1);
    const { filename } = storeStub.calls[0];
    assert.match(filename, /^[0-9a-f]{16}\.json$/);
    assert.equal(filename, `${sha256Hex('hash-me').substring(0, 16)}.json`);
  });
});
