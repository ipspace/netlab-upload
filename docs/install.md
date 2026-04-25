# Cloudflare Installation Guide

This document explains how to deploy the `netlab-upload` Cloudflare Worker under
the `netlab.tools` domain.

## Prerequisites

| Tool / Account | Notes |
|----------------|-------|
| [Node.js](https://nodejs.org/) ≥ 18 | Required by Wrangler |
| [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/) | `npm install -g wrangler` |
| Cloudflare account | Free tier is sufficient for the Worker itself |
| `netlab.tools` domain added to Cloudflare | The domain must use Cloudflare as its DNS provider |
| GitHub account | For the storage repository |

---

## Step 1 – Create the GitHub storage repository

1. Create a **private** GitHub repository (e.g. `netlab-data`) that will hold the
   uploaded JSON files.
2. Create a fine-grained Personal Access Token (PAT) with these permissions
   scoped to that repository only:
   - **Contents** → Read and Write
3. Note the token value – you will need it in Step 4.

---

## Step 2 – Clone and install dependencies

```bash
git clone https://github.com/ipspace/netlab-upload.git
cd netlab-upload
npm install
```

---

## Step 3 – Authenticate Wrangler with Cloudflare

```bash
wrangler login
```

Follow the browser prompt to authorise Wrangler against your Cloudflare account.

---

## Step 4 – Store secrets

Secrets are injected into the Worker at runtime and are never stored in the
repository.  Run the following commands and paste the corresponding values when
prompted:

```bash
wrangler secret put GITHUB_TOKEN   # GitHub PAT from Step 1
wrangler secret put GITHUB_OWNER   # GitHub username / organisation
wrangler secret put GITHUB_REPO    # Repository name (e.g. netlab-data)
```

Verify the secrets were registered:

```bash
wrangler secret list
```

---

## Step 5 – Deploy the Worker

```bash
npm run deploy
# or: wrangler deploy
```

Wrangler will print the default `*.workers.dev` URL.  The Worker is now live.

---

## Step 6 – Assign a custom domain

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/) open
   **Workers & Pages → netlab-upload → Settings → Triggers → Custom Domains**.
2. Click **Add Custom Domain** and enter `upload.netlab.tools` (or the subdomain
   of your choice).
3. Cloudflare will create the DNS record automatically.

Alternatively, add a route in `wrangler.toml`:

```toml
routes = [
  { pattern = "upload.netlab.tools/upload", zone_name = "netlab.tools" }
]
```

Then re-deploy with `npm run deploy`.

---

## Step 7 – Configure rate limiting (recommended)

Cloudflare's rate limiting rules protect the endpoint against DoS/abuse.

### Option A – Dashboard

1. Go to **Security → WAF → Rate limiting rules**.
2. Create a new rule:
   - **Expression**: `http.request.uri.path eq "/upload"`
   - **Action**: Block
   - **Rate**: 60 requests per minute per IP
   - **Duration**: 1 minute

### Option B – `wrangler.toml` (Workers Paid plan only)

Uncomment and adjust the `[[unsafe.bindings]]` block in `wrangler.toml` to
attach a Cloudflare Rate Limiter binding, then update `src/worker.js` to
call `env.RATE_LIMITER.limit({ key: clientIP })`.

---

## Step 8 – Smoke test

```bash
curl -s -X POST https://upload.netlab.tools/upload \
     -H "Content-Type: application/json" \
     -d '{"_id": "my-test-id", "version": "1.0"}' | jq .
```

Expected response:

```json
{
  "ok": true,
  "file": "<16-hex-chars>.json"
}
```

Check the GitHub storage repository – a new file should appear under `data/`.

---

## Updating the Worker

Pull the latest code and redeploy:

```bash
git pull
npm run deploy
```

Secrets are preserved across deployments and do not need to be re-entered unless
they change.

---

## Removing the Worker

```bash
wrangler delete
```

This removes the Worker and its secrets from Cloudflare.  The GitHub storage
repository and its contents are unaffected.
