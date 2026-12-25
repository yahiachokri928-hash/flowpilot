# FlowPilot Architecture & Production Design

## System Topology

```
                        ┌──────────────────────────────────┐
                        │  React 19 + Vite + Tailwind v4   │
                        │  (SPA, in-memory JWT, WS client) │
                        └────────────────┬─────────────────┘
                                         │ HTTPS + WSS (/api, /ws)
                                         ▼
                        ┌──────────────────────────────────┐
                        │   Express API + WS Hub           │
                        │   (server.ts)                    │
                        │   • Env validation (server/env)  │
                        │   • CORS allowlist & CSRF guard  │
                        │   • Rate limiters                │
                        │   • Rotating HttpOnly refresh    │
                        │   • Server-side Gemini AI proxy  │
                        └───────┬──────────┬──────────┬────┘
                                │          │          │
          ┌─────────────────────┘          │          └─────────────────────┐
          ▼                                ▼                                ▼
┌──────────────────┐            ┌──────────────────┐            ┌──────────────────┐
│  MongoDB 7       │            │  Redis 7 (AOF)   │            │  SMTP Relay      │
│  (server/mongo)  │            │  BullMQ Queue    │            │  (server/mailer) │
│  11 collections  │            │  (server/queue)  │            │  Nodemailer +    │
│  + TTL indexes   │            └────────┬─────────┘            │  retry backoff   │
└────────▲─────────┘                     │                      └──────────────────┘
         │                               ▼
         │                      ┌──────────────────┐
         └──────────────────────┤  Dedicated Worker│
                                │  (server/worker) │
                                │  • BullMQ Worker │
                                │  • node-cron     │
                                │  • DAG Engine    │
                                └──────────────────┘
```

## Runtime Modes (Explicit, Zero Silent Production Fallbacks)

When `NODE_ENV=production`:
- `server/env.ts` aborts startup unless `JWT_SECRET` (>= 32 chars), `CREDENTIALS_KEY` (>= 32 chars), `MONGODB_URI`, `REDIS_URL`, and `CORS_ALLOWED_ORIGINS` are set.
- `server/storage.ts` refuses to fall back to `data/flowpilot.store.json`. MongoDB connectivity errors abort startup immediately.
- `server/queue.ts` requires `REDIS_URL` and initializes persistent BullMQ queues with exponential backoff and stalled-job recovery.

In `development` / preview mode (when external daemons are absent):
- Storage explicitly reports `storageMode: "json-dev"` via `/api/health`.
- Queue explicitly reports `queue.mode: "in-process"` via `/api/health`.
- Mailer explicitly reports `smtpMode: "sandbox_outbox"` when `SMTP_HOST` is unset.

## Security Architecture

1. **Authentication & Sessions** (`server/crypto.ts`, `server/sessions.ts`):
   - Passwords hashed with per-user `scrypt` salt and compared with `crypto.timingSafeEqual`.
   - Short-lived HS256 access JWTs (15-minute TTL) held **only in JS memory** — never written to `localStorage` or `sessionStorage`.
   - Opaque rotating refresh tokens (`fpr_*`) stored SHA-256 hashed in `refreshSessions` and sent via `HttpOnly` cookie (`Secure; SameSite=None; Partitioned` over HTTPS/production; `SameSite=Lax` on plain local HTTP).
   - Refresh token replay/reuse triggers immediate revocation of **all** active sessions for that user.
   - Cookie-authenticated `POST` routes (`/api/auth/refresh`, `/api/auth/logout`) enforce Origin validation or `X-Requested-With: FlowPilot` CSRF verification.
2. **RBAC & Tenant Isolation**:
   - Every query and mutation scopes records by `req.auth.orgId`.
   - Role checks (`admin`, `editor`, `viewer`) guard destructive actions, workflow edits, outbox retries, AI generation, integrations, and org settings.
   - API keys are SHA-256 hashed; editors cannot mint `admin` API keys.
3. **SSRF & DNS Rebinding Protection** (`server/ssrf.ts`):
   - `validateOutboundUrlWithDns()` blocks non-HTTP(S) schemes, embedded credentials, literal private/loopback/metadata/multicast IPs, **and** resolves DNS A/AAAA records to reject domains resolving to blocked ranges.
4. **Rate Limiting** (`server/rateLimit.ts`):
   - Bounded-memory sliding-window rate limiters emit standard `X-RateLimit-*` and `Retry-After` headers and return `429` on `/api/auth/*`, `/api/ai/generate-workflow`, and `/api/webhooks/:orgId/:workflowId/:webhookKey`.
5. **Credential Encryption**:
   - Integration credentials are encrypted at rest with AES-256-GCM using `CREDENTIALS_KEY`.
   - Sensitive fields (`webhookUrl`, `secret`, `token`, `key`, `password`, `authorization`, `credential`) are masked in API responses and skipped on blank updates.

## Data Model (MongoDB Collections & Indexes)

| Collection | Key Indexes |
| --- | --- |
| `organizations` | unique `id`, unique `slug` |
| `users` | unique `id`, unique `email`, `{ orgId, role }` |
| `passwordResets` | unique `id`, unique `tokenHash`, TTL `expiresAtDate` |
| `refreshSessions` | unique `id`, unique `tokenHash`, `{ userId, revokedAt }`, TTL `expiresAtDate` |
| `workflows` | unique `id`, `{ orgId, status, updatedAt }`, `{ orgId, eventTopic }`, `{ status, scheduleEnabled }` |
| `executions` | unique `id`, `{ orgId, startedAt }`, `{ orgId, workflowId, startedAt }`, `{ orgId, status }` |
| `integrations` | unique `id`, `{ orgId, provider }` |
| `apiKeys` | unique `id`, unique `keyHash`, `{ orgId, revokedAt }` |
| `documents` | unique `id`, `{ orgId, collection, createdAt }` |
| `outbox` | unique `id`, `{ orgId, sentAt }`, `{ orgId, deliveryStatus }` |
| `activities` | unique `id`, `{ orgId, createdAt }` |

## Background Processing & Scheduling

- **BullMQ Queue** (`server/queue.ts`): Persistent Redis job queue with `attempts: 3`, exponential backoff (`1000ms`), `lockDuration: 60000ms`, `stalledInterval: 30000ms`, and `maxStalledCount: 2`.
- **Standalone Worker** (`server/worker.ts`): Runs independently in Docker Compose (`worker` service) with `ENABLE_WORKER_IN_APP=false` on the `app` container.
- **Cron Scheduler** (`server/scheduler.ts`): Uses `node-cron` to validate 5-field cron expressions, sync schedules on workflow save/pause/delete, and hydrate all active scheduled workflows from DB on boot so schedules survive restarts.

## Observability & Health Check

- `GET /api/health` returns HTTP `200` when DB and queue pings succeed (`503` otherwise), including `env`, `storageMode`, `databaseOk`, `queue` counts, `queueOk`, `smtpMode`, and `schedulerActiveJobs`.
- Structured JSON logs via `server/logger.ts`.
