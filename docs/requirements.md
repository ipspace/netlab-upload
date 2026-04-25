# Requirements

## Overview

`netlab-upload` is a lightweight HTTP service that accepts netlab usage-report
documents (JSON) and stores each one as an individual file in a designated
GitHub repository.  Every upload produces a separate Git commit.

## Functional Requirements

### Upload Endpoint

| # | Requirement |
|---|-------------|
| F1 | The service exposes a single HTTP endpoint: `POST /upload`. |
| F2 | The request body must be a valid JSON **object** with a non-empty string field `_id`. |
| F3 | The value of `_id` is hashed with SHA-256.  The first 16 hexadecimal characters of the digest are used as the base filename; the stored file is named `<16-hex-chars>.json`. |
| F4 | The `_id` field is **removed** from the document before it is stored, to prevent anyone from squatting on another user's results. |
| F5 | If a file with the same derived name already exists in the repository, it is **overwritten** (the GitHub API commit replaces its content). |
| F6 | Each successful upload results in exactly one Git commit in the storage repository. |
| F7 | On success the service returns HTTP 200 with a JSON body `{"ok": true, "file": "<filename>"}`. |

### Error Handling

| # | Requirement |
|---|-------------|
| E1 | Requests with an HTTP method other than `POST` receive **405 Method Not Allowed**. |
| E2 | Requests to any path other than `/upload` receive **404 Not Found**. |
| E3 | Requests whose `Content-Type` is not `application/json` receive **415 Unsupported Media Type**. |
| E4 | Request bodies larger than 100 KB receive **413 Content Too Large**. |
| E5 | Requests with a malformed (non-parseable) JSON body receive **400 Bad Request**. |
| E6 | Requests missing `_id`, or where `_id` is not a non-empty string, receive **400 Bad Request**. |
| E7 | If the GitHub API call fails for any reason, the service returns **500 Internal Server Error** without exposing internal details to the caller. |

## Non-Functional Requirements

### Deployment

| # | Requirement |
|---|-------------|
| N1 | The service is implemented as a **Cloudflare Worker** and deployed under the `netlab.tools` domain. |
| N2 | The service must also be runnable locally as a plain Node.js HTTP server (for offline development and testing). |

### Security

| # | Requirement |
|---|-------------|
| S1 | The GitHub repository name, organisation/owner, and access token are stored as **secrets** (Cloudflare Worker secrets / environment variables) and are never committed to source code. |
| S2 | The GitHub token must have only the minimum permissions required to create and update files in the storage repository (`contents: write`). |
| S3 | The source code and the configuration are kept in a **public** GitHub repository; no secrets may appear in the codebase. |
| S4 | The service implements **basic DoS protection**: request bodies are limited to 100 KB (F-E4); Cloudflare rate-limiting rules should be configured to reject excessive requests per IP (see `docs/install.md`). |
| S5 | The local development server enforces an in-process rate limit of 60 requests per minute per IP address. |

### Simplicity & Availability

| # | Requirement |
|---|-------------|
| A1 | The service is not mission-critical; simplicity is preferred over high availability. |
| A2 | No persistent state (database, cache, queue) is used beyond the GitHub repository itself. |
