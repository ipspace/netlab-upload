# Offline / Local Installation Guide

This document explains how to run the `netlab-upload` service locally on your
machine for development and testing – no Cloudflare account or live GitHub
credentials are required for the basic workflow.

## Prerequisites

| Tool | Version | Notes |
|------|---------|-------|
| [Node.js](https://nodejs.org/) | ≥ 18 | Provides built-in `fetch` and `--test` runner |
| `git` | any | For cloning the repository |

---

## Quick start

### 1 – Clone and enter the repository

```bash
git clone https://github.com/ipspace/netlab-upload.git
cd netlab-upload
```

### 2 – Configure environment variables

The local server reads its configuration from environment variables.  Create a
`.env` file in the project root (**never commit this file**):

```dotenv
# .env  –  kept out of Git by .gitignore
GITHUB_TOKEN=ghp_your_personal_access_token
GITHUB_OWNER=your-github-username
GITHUB_REPO=netlab-data
PORT=3000
```

If you only want to test request validation without actually writing to GitHub,
you can set fake values – the server will return `500` on the GitHub step but
will correctly validate all earlier checks.

### 3 – Start the server

**Node.js 20.6+ (built-in dotenv support):**

```bash
node --env-file=.env local/server.js
```

**Older Node.js / manual export:**

```bash
export GITHUB_TOKEN=ghp_your_personal_access_token
export GITHUB_OWNER=your-github-username
export GITHUB_REPO=netlab-data
export PORT=3000
node local/server.js
```

The server prints:

```
netlab-upload local server listening on http://localhost:3000/upload
```

---

## Sending a test request

```bash
curl -s -X POST http://localhost:3000/upload \
     -H "Content-Type: application/json" \
     -d '{"_id": "my-test-id", "version": "1.0", "platform": "linux"}' | jq .
```

Expected success response (with valid GitHub credentials):

```json
{
  "ok": true,
  "file": "b94f5dbc3b12982a.json"
}
```

### Error cases to verify manually

```bash
# Wrong method
curl -s -X GET http://localhost:3000/upload | jq .

# Wrong Content-Type
curl -s -X POST http://localhost:3000/upload \
     -H "Content-Type: text/plain" -d '{"_id":"x"}' | jq .

# Missing _id
curl -s -X POST http://localhost:3000/upload \
     -H "Content-Type: application/json" \
     -d '{"foo": "bar"}' | jq .

# Invalid JSON
curl -s -X POST http://localhost:3000/upload \
     -H "Content-Type: application/json" \
     -d 'not-json' | jq .
```

---

## Running the automated tests

The test suite uses Node.js's built-in test runner (no extra dependencies):

```bash
node --test test/
```

All tests should pass.  The integration tests start the server on a random port
and exercise the HTTP layer directly.  No real GitHub credentials are required
for the test suite – the test that actually calls GitHub is designed to accept
either `200` or `500`.

---

## Rate limiting behaviour

The local server enforces a simple in-process rate limit:

- **60 requests per minute per IP address.**
- Requests that exceed this limit receive `429 Too Many Requests`.

This limit is intentionally low to mirror production behaviour.  You can adjust
the constants `RATE_LIMIT_MAX` and `RATE_LIMIT_WINDOW_MS` in `local/server.js`
for your own testing.

---

## Running with Wrangler (local Cloudflare simulation)

If you want to test the actual Cloudflare Worker code locally:

### 1 – Install dependencies

```bash
npm install
```

### 2 – Set secrets for local Wrangler

```bash
# Creates .dev.vars (automatically ignored by Git via .gitignore)
echo 'GITHUB_TOKEN="ghp_your_token"' >> .dev.vars
echo 'GITHUB_OWNER="your-username"' >> .dev.vars
echo 'GITHUB_REPO="netlab-data"' >> .dev.vars
```

### 3 – Start the local Wrangler development server

```bash
npm run dev
# or: wrangler dev
```

Wrangler starts a local server (usually on `http://localhost:8787`).

### 4 – Send a test request

```bash
curl -s -X POST http://localhost:8787/upload \
     -H "Content-Type: application/json" \
     -d '{"_id": "my-test-id", "version": "1.0"}' | jq .
```

---

## Project layout

```
netlab-upload/
├── src/
│   └── worker.js        Cloudflare Worker source
├── local/
│   └── server.js        Standalone Node.js server (offline use)
├── test/
│   └── server.test.js   Node.js built-in test-runner tests
├── docs/
│   ├── requirements.md  Functional & non-functional requirements
│   ├── install.md       Cloudflare deployment guide
│   └── offline.md       This file
├── wrangler.toml        Wrangler / Cloudflare Worker configuration
└── package.json
```
