/**
 * Cloudflare Worker: netlab-upload
 *
 * Accepts POST /upload with a JSON body containing an "_id" field.
 * The "_id" value is hashed (SHA-256) and the first 16 hex characters are
 * used as the filename (+ .json) stored in a GitHub repository.
 * The "_id" field is removed from the stored document to prevent squatting.
 * Every upload creates a separate Git commit.
 */

const MAX_BODY_SIZE = 100 * 1024; // 100 KB
const UPLOAD_PATH = '/upload';

/**
 * Compute SHA-256 of a string and return a lowercase hex digest.
 */
async function sha256Hex(str) {
  const data = new TextEncoder().encode(str);
  const buffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(buffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Encode a UTF-8 string to base64 in a way that is safe for GitHub's API
 * (which requires standard base64, not URL-safe base64).
 */
function toBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/**
 * Store a JSON document as a file in the configured GitHub repository.
 * Creates the file if it does not exist; overwrites it if it does.
 * Each call results in a separate commit.
 */
async function storeInGitHub(env, filename, jsonContent) {
  const { GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO } = env;
  const filePath = `data/${filename}`;
  const apiUrl = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/contents/${filePath}`;

  const commonHeaders = {
    Authorization: `Bearer ${GITHUB_TOKEN}`,
    Accept: 'application/vnd.github.v3+json',
    'Content-Type': 'application/json',
    'User-Agent': 'netlab-upload-worker/1.0',
  };

  // Fetch existing file SHA (needed for updates).
  let sha;
  const getResp = await fetch(apiUrl, { headers: commonHeaders });
  if (getResp.ok) {
    const existing = await getResp.json();
    sha = existing.sha;
  } else if (getResp.status !== 404) {
    throw new Error(`GitHub GET failed: ${getResp.status}`);
  }

  const payload = {
    message: `upload ${filename}`,
    content: toBase64(jsonContent),
    ...(sha ? { sha } : {}),
  };

  const putResp = await fetch(apiUrl, {
    method: 'PUT',
    headers: commonHeaders,
    body: JSON.stringify(payload),
  });

  if (!putResp.ok) {
    const errorBody = await putResp.text();
    throw new Error(`GitHub PUT failed: ${putResp.status} – ${errorBody}`);
  }

  return putResp.json();
}

/**
 * Build a JSON error response.
 */
function errorResponse(message, status) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Only serve the upload endpoint.
    if (url.pathname !== UPLOAD_PATH) {
      return errorResponse('Not Found', 404);
    }

    // Only POST is accepted.
    if (request.method !== 'POST') {
      return errorResponse('Method Not Allowed', 405);
    }

    // Reject oversized requests early (Content-Length header check).
    const contentLengthHeader = request.headers.get('Content-Length');
    if (contentLengthHeader !== null) {
      const contentLength = parseInt(contentLengthHeader, 10);
      if (!Number.isFinite(contentLength) || contentLength > MAX_BODY_SIZE) {
        return errorResponse('Request body too large', 413);
      }
    }

    // Require JSON content type.
    const contentType = request.headers.get('Content-Type') ?? '';
    if (!contentType.includes('application/json')) {
      return errorResponse('Content-Type must be application/json', 415);
    }

    // Read body (enforce size limit on actual bytes received).
    let bodyText;
    try {
      bodyText = await request.text();
    } catch {
      return errorResponse('Failed to read request body', 400);
    }

    if (bodyText.length > MAX_BODY_SIZE) {
      return errorResponse('Request body too large', 413);
    }

    // Parse JSON.
    let data;
    try {
      data = JSON.parse(bodyText);
    } catch {
      return errorResponse('Invalid JSON body', 400);
    }

    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      return errorResponse('JSON body must be an object', 400);
    }

    // Validate _id field.
    if (!Object.prototype.hasOwnProperty.call(data, '_id')) {
      return errorResponse('Missing required field: _id', 400);
    }
    if (typeof data._id !== 'string' || data._id.trim() === '') {
      return errorResponse('Field _id must be a non-empty string', 400);
    }

    const id = data._id;

    // Derive filename: first 16 hex chars of SHA-256(_id) + ".json".
    const hash = await sha256Hex(id);
    const filename = `${hash.substring(0, 16)}.json`;

    // Remove _id before storing.
    const { _id: _removed, ...storedData } = data;

    // Upload to GitHub.
    try {
      await storeInGitHub(env, filename, JSON.stringify(storedData, null, 2));
    } catch (err) {
      console.error('GitHub upload error:', err);
      return errorResponse('Failed to store data', 500);
    }

    return new Response(JSON.stringify({ ok: true, file: filename }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};
