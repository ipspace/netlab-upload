#!/usr/bin/env node
/**
 * local/server.js
 *
 * A minimal HTTP server that replicates the Cloudflare Worker behaviour for
 * offline development and testing.  It does NOT require wrangler or a
 * Cloudflare account.
 *
 * Environment variables (set in the shell or in a .env file loaded via
 * `--env-file .env` with Node >= 20.6):
 *   GITHUB_TOKEN   – GitHub personal access token (repo scope)
 *   GITHUB_OWNER   – GitHub username / organisation that owns the repository
 *   GITHUB_REPO    – GitHub repository name where uploads are stored
 *   PORT           – TCP port to listen on (default: 3000)
 *
 * Usage:
 *   node local/server.js
 *
 *   # with Node 20.6+ dotenv support:
 *   node --env-file=.env local/server.js
 */

'use strict';

const http = require('node:http');
const crypto = require('node:crypto');
const https = require('node:https');

// ─── Configuration ────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? '3000', 10);
const MAX_BODY_SIZE = 100 * 1024; // 100 KB
const UPLOAD_PATH = '/upload';

// Simple in-process rate limiter: max requests per window per IP.
const RATE_LIMIT_MAX = 60;       // requests
const RATE_LIMIT_WINDOW_MS = 60_000; // 1 minute

// ─── Rate limiter ─────────────────────────────────────────────────────────────

/** @type {Map<string, {count: number, resetAt: number}>} */
const rateLimitMap = new Map();

/**
 * Returns true when the request should be rate-limited (rejected).
 * @param {string} ip
 */
function isRateLimited(ip) {
  const now = Date.now();
  let entry = rateLimitMap.get(ip);

  if (!entry || now >= entry.resetAt) {
    entry = { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS };
    rateLimitMap.set(ip, entry);
    return false;
  }

  entry.count += 1;

  if (entry.count > RATE_LIMIT_MAX) {
    return true;
  }

  return false;
}

// Periodically clean up expired entries to avoid memory leaks.
// unref() lets the process exit naturally when no other work remains.
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimitMap) {
    if (now >= entry.resetAt) rateLimitMap.delete(ip);
  }
}, RATE_LIMIT_WINDOW_MS).unref();

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Compute SHA-256 hex digest of a string.
 * @param {string} str
 * @returns {string}
 */
function sha256Hex(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

/**
 * Send a JSON response.
 * @param {http.ServerResponse} res
 * @param {number} status
 * @param {object} body
 */
function jsonResponse(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

/**
 * Read the full request body, enforcing a byte-size limit.
 * @param {http.IncomingMessage} req
 * @returns {Promise<string>}
 */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    let size = 0;

    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_SIZE) {
        // Drain remaining data so the connection stays usable.
        req.resume();
        reject(new Error('TOO_LARGE'));
        return;
      }
      body += chunk.toString('utf8');
    });

    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/**
 * Make an HTTPS request and return { statusCode, body }.
 * @param {object} options  – options for https.request()
 * @param {string|undefined} requestBody
 * @returns {Promise<{statusCode: number, body: string}>}
 */
function httpsRequest(options, requestBody) {
  return new Promise((resolve, reject) => {
    const req = https.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body: data }));
    });
    req.on('error', reject);
    if (requestBody) req.write(requestBody);
    req.end();
  });
}

// ─── GitHub integration ───────────────────────────────────────────────────────

/**
 * Store jsonContent as data/<filename> in the configured GitHub repository.
 * @param {string} filename
 * @param {string} jsonContent
 */
async function storeInGitHub(filename, jsonContent) {
  const { GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO } = process.env;

  if (!GITHUB_TOKEN || !GITHUB_OWNER || !GITHUB_REPO) {
    throw new Error('Missing GitHub environment variables (GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO)');
  }

  const filePath = `data/${filename}`;
  const host = 'api.github.com';
  const path = `/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${filePath}`;

  const commonHeaders = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: 'application/vnd.github.v3+json',
    'User-Agent': 'netlab-upload-local/1.0',
  };

  // Fetch existing file SHA.
  let sha;
  const getResult = await httpsRequest({ host, path, method: 'GET', headers: commonHeaders });

  if (getResult.statusCode === 200) {
    sha = JSON.parse(getResult.body).sha;
  } else if (getResult.statusCode !== 404) {
    throw new Error(`GitHub GET failed: ${getResult.statusCode}`);
  }

  const payload = JSON.stringify({
    message: `upload ${filename}`,
    content: Buffer.from(jsonContent, 'utf8').toString('base64'),
    ...(sha ? { sha } : {}),
  });

  const putHeaders = {
    ...commonHeaders,
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
  };

  const putResult = await httpsRequest({ host, path, method: 'PUT', headers: putHeaders }, payload);

  if (putResult.statusCode !== 200 && putResult.statusCode !== 201) {
    throw new Error(`GitHub PUT failed: ${putResult.statusCode} – ${putResult.body}`);
  }
}

// ─── Request handler ──────────────────────────────────────────────────────────

/**
 * Process one HTTP request.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {Function} storeFn  async (filename, jsonContent) => void
 */
async function handleRequest(req, res, storeFn) {
  const reqUrl = new URL(req.url, `http://${req.headers.host}`);

  if (reqUrl.pathname !== UPLOAD_PATH) {
    return jsonResponse(res, 404, { error: 'Not Found' });
  }

  if (req.method !== 'POST') {
    return jsonResponse(res, 405, { error: 'Method Not Allowed' });
  }

  // Rate limiting by source IP.
  const clientIp = req.headers['x-forwarded-for']?.split(',')[0].trim()
    ?? req.socket.remoteAddress
    ?? 'unknown';

  if (isRateLimited(clientIp)) {
    return jsonResponse(res, 429, { error: 'Too Many Requests' });
  }

  // Content-Length check.
  const contentLengthHeader = req.headers['content-length'];
  if (contentLengthHeader !== undefined) {
    const contentLength = parseInt(contentLengthHeader, 10);
    if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_SIZE) {
      // Close the connection so a mismatched Content-Length can't stall it.
      res.setHeader('Connection', 'close');
      req.resume();
      return jsonResponse(res, 413, { error: 'Request body too large' });
    }
  }

  // Content-Type check.
  const contentType = req.headers['content-type'] ?? '';
  if (!contentType.includes('application/json')) {
    return jsonResponse(res, 415, { error: 'Content-Type must be application/json' });
  }

  // Read body.
  let bodyText;
  try {
    bodyText = await readBody(req);
  } catch (err) {
    if (err.message === 'TOO_LARGE') {
      return jsonResponse(res, 413, { error: 'Request body too large' });
    }
    return jsonResponse(res, 400, { error: 'Failed to read request body' });
  }

  // Parse JSON.
  let data;
  try {
    data = JSON.parse(bodyText);
  } catch {
    return jsonResponse(res, 400, { error: 'Invalid JSON body' });
  }

  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return jsonResponse(res, 400, { error: 'JSON body must be an object' });
  }

  // Validate _id.
  if (!Object.prototype.hasOwnProperty.call(data, '_id')) {
    return jsonResponse(res, 400, { error: 'Missing required field: _id' });
  }
  if (typeof data._id !== 'string' || data._id.trim() === '') {
    return jsonResponse(res, 400, { error: 'Field _id must be a non-empty string' });
  }

  const id = data._id;

  // Derive filename.
  const hash = sha256Hex(id);
  const filename = `${hash.substring(0, 16)}.json`;

  // Strip _id.
  const { _id: _removed, ...storedData } = data;

  // Upload to GitHub.
  try {
    await storeFn(filename, JSON.stringify(storedData, null, 2));
  } catch (err) {
    console.error('GitHub upload error:', err.message);
    return jsonResponse(res, 500, { error: 'Failed to store data' });
  }

  return jsonResponse(res, 200, { ok: true, file: filename });
}

// ─── Server bootstrap ─────────────────────────────────────────────────────────

/**
 * Create (but do not start) an HTTP server.
 * @param {Function} [storeFn]  Optional override for the store function
 *   (defaults to storeInGitHub).  Useful for testing.
 * @returns {http.Server}
 */
function createServer(storeFn) {
  const store = storeFn ?? storeInGitHub;
  return http.createServer((req, res) => {
    handleRequest(req, res, store).catch((err) => {
      console.error('Unhandled error:', err);
      if (!res.headersSent) {
        jsonResponse(res, 500, { error: 'Internal Server Error' });
      }
    });
  });
}

// Only start automatically when run as the main script.
if (require.main === module) {
  const server = createServer();
  server.listen(PORT, () => {
    console.log(`netlab-upload local server listening on http://localhost:${PORT}${UPLOAD_PATH}`);
  });
}

module.exports = { createServer, sha256Hex, isRateLimited }; // exported for tests
