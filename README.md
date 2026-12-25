# FlowPilot — AI-Assisted Visual Workflow Automation Platform

FlowPilot is a full-stack SaaS workflow automation platform for designing, validating, executing, and monitoring directed automation graphs without writing code.

See [`ARCHITECTURE.md`](./ARCHITECTURE.md) for the complete system topology, security architecture, MongoDB index schema, and worker/scheduler design.

It provides account workspaces, a visual DAG workflow editor, manual and webhook execution, conditional branches, integrations, execution monitoring, email outbox/retry tools, and server-side Gemini-assisted workflow drafts.

## Requirements

- Node.js 20.19+ or 22.12+
- npm (a `package-lock.json` is included)
- Docker/Docker Compose for the production-like MongoDB/Redis deployment
- MongoDB 7 and Redis 7 for production mode
- Optional SMTP relay or a local SMTP sink such as Mailpit

The project declares Bun 1.5.0, but npm is supported and reproducible local setup is available with `npm ci`.

## Production-Ready Stack

- **Frontend:** React 19, TypeScript, Tailwind CSS v4, Recharts, Lucide Icons — responsive dashboard, mobile/tablet slide-over Node Palette and Node Inspector drawers, staged AI progress indicator with cancellation, and SVG/HTML DAG canvas.
- **Backend API:** Node.js, Express, TypeScript (`server.ts`), Zod startup env validation (`server/env.ts`), strict CORS allowlist, CSRF verification, sliding-window rate limiters (`server/rateLimit.ts`), structured JSON logging (`server/logger.ts`).
- **Authentication & Sessions:** `scrypt` salted password hashing, short-lived in-memory access JWTs (15 min), and rotating opaque refresh tokens in `HttpOnly` cookies with replay/reuse revocation (`server/sessions.ts`).
- **Database:** Real MongoDB 7 driver (`server/mongo.ts`) with indexes across 11 collections and TTL expiry on reset/refresh tokens. **JSON fallback is strictly disabled when `NODE_ENV=production`.**
- **Queue & Scheduling:** Persistent Redis + BullMQ queue and standalone worker (`server/queue.ts`, `server/worker.ts`) with exponential backoff retries and stalled-job recovery, plus `node-cron` scheduler (`server/scheduler.ts`) hydrated from database on startup.
- **Email Delivery:** Real Nodemailer SMTP transport (`server/mailer.ts`) with retry backoff, delivery status (`queued`, `sent`, `failed`), `messageId`, error capture, and manual outbox retry (`POST /api/outbox/:id/retry`). Captures transparently to `sandbox_outbox` when `SMTP_HOST` is unset in non-production.
- **SSRF Protection:** DNS-resolving outbound URL validation (`server/ssrf.ts`) guarding HTTP workflow nodes and integration tests against private IPs, metadata endpoints, and DNS rebinding.
- **AI Workflow Assistant:** Server-side Gemini (`@google/genai` Interactions API) generating validated, editable draft graphs with per-node explanations. Drafts are never executed without user approval.

## Local Development

```bash
npm ci
cp .env.example .env
# Set GEMINI_API_KEY in .env to enable AI workflow generation
npm run dev
```

Open `http://localhost:3000`. MongoDB is mandatory; if `MONGODB_URI` is unset or MongoDB is unreachable, startup fails. Redis is optional in development and the app may use an in-process queue.

Useful commands:

```bash
npm run lint
npm run build
npm test
npm run dev
```

## Environment Variables

| Variable | Purpose |
| --- | --- |
| `GEMINI_API_KEY` | Optional server-side Gemini workflow generation key |
| `APP_URL` | Public application URL |
| `PORT` | HTTP/WebSocket port (default 3000) |
| `NODE_ENV` | `development`, `test`, or `production` |
| `JWT_SECRET` | Access-token signing secret; required in production |
| `CREDENTIALS_KEY` | Integration credential encryption key; required in production |
| `MONGODB_URI` | MongoDB connection string; required for every environment |
| `MONGODB_DB_NAME` | MongoDB database name |
| `REDIS_URL` | Redis/BullMQ connection string; required in production |
| `CORS_ALLOWED_ORIGINS` | Comma-separated origin allowlist; required in production |
| `SMTP_HOST` | SMTP host; unset enables sandbox email behavior in development |
| `SMTP_PORT` | SMTP port |
| `SMTP_SECURE` | Use implicit TLS |
| `SMTP_USER`, `SMTP_PASS` | Optional SMTP credentials |
| `SMTP_FROM` | Sender address |
| `QUEUE_CONCURRENCY` | Worker concurrency |
| `ENABLE_WORKER_IN_APP` | Run the worker in the API process |

Never commit `.env`. `.env.example` contains placeholders only. Generate independent strong secrets for `JWT_SECRET` and `CREDENTIALS_KEY`.

## Local Permanent MongoDB

MongoDB is the only supported storage backend. A local Docker MongoDB container can use a named volume and bind to localhost:

```bash
docker volume create flowpilot_mongo_data
docker run -d --name flowpilot-local-mongo \
  -p 127.0.0.1:27019:27017 \
  -v flowpilot_mongo_data:/data/db \
  mongo:7
```

Use `MONGODB_URI=mongodb://127.0.0.1:27019/flowpilot` and `MONGODB_DB_NAME=flowpilot` locally. The container should not be published outside localhost.

## Known Limitations / Not Fully Verified

- Development in-process queue and optional sandbox email mode are available; MongoDB is always required.
- Some browser automation items were not comprehensively verified, including every responsive viewport, drag-and-drop across browsers, and all role/permission combinations.
- Live Gemini behavior depends on a valid key and provider/network availability.
- Live external SMTP, MongoDB/Redis production deployment, paid services and production integrations require appropriate credentials and infrastructure.
- The existing 401/429 console events must be interpreted in context: logged-out/expired sessions and configured rate limiting are expected; other occurrences require endpoint/request-specific investigation.

## Automated Tests

```bash
npm test
```

Runs both:
- `tests/engine.test.ts` — DAG validation, cycle detection, condition evaluator, template interpolation, SSRF IP checks, crypto primitives, and end-to-end execution with branching and retries.
- `tests/production.test.ts` — startup env validation & production abort, JSON fallback refusal in production, rate limiter `429` + `Retry-After`, DNS rebinding SSRF checks, refresh-token rotation & reuse revocation, cron scheduler validation/hydration, SMTP delivery/retry/failure tracking, concurrent executions, and simulated restart persistence.

## Production Deployment (Docker Compose)

1. Generate 32+ character secrets:
   ```bash
   openssl rand -hex 32  # JWT_SECRET
   openssl rand -hex 32  # CREDENTIALS_KEY
   ```
2. Configure `.env`:
   ```env
   NODE_ENV=production
   APP_URL=https://flowpilot.yourdomain.com
   CORS_ALLOWED_ORIGINS=https://flowpilot.yourdomain.com
   JWT_SECRET=<generated-64-hex>
   CREDENTIALS_KEY=<generated-64-hex>
   GEMINI_API_KEY=<your-gemini-key>
   MONGODB_URI=mongodb://mongo:27017/flowpilot
   REDIS_URL=redis://redis:6379
   SMTP_HOST=smtp.yourprovider.com
   SMTP_PORT=587
   SMTP_SECURE=false
   SMTP_USER=<smtp-user>
   SMTP_PASS=<smtp-pass>
   SMTP_FROM="FlowPilot <no-reply@yourdomain.com>"
   ```
3. Launch API, dedicated worker, MongoDB, and Redis (with AOF persistence and health checks):
   ```bash
   docker compose up --build -d
   ```
4. Verify health:
   ```bash
   curl http://localhost:3000/api/health
   ```

## Key API Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/api/health` | Liveness/readiness check (DB, queue, SMTP mode, scheduler) |
| `POST` | `/api/auth/register` | Create org & admin user, issue access JWT + `HttpOnly` refresh cookie |
| `POST` | `/api/auth/login` | Authenticate, issue access JWT + `HttpOnly` refresh cookie |
| `POST` | `/api/auth/refresh` | Rotate `HttpOnly` refresh cookie and mint new access JWT |
| `POST` | `/api/auth/logout` | Revoke refresh session and clear cookie |
| `POST` | `/api/auth/forgot-password` | Generate single-use password reset token |
| `POST` | `/api/auth/reset-password` | Reset password and revoke all active refresh sessions |
| `GET/POST` | `/api/workflows` | List or create workflows (validates cron expressions) |
| `PUT/DELETE` | `/api/workflows/:id` | Update/delete workflow and sync cron schedule |
| `POST` | `/api/workflows/:id/execute` | Enqueue asynchronous DAG execution |
| `POST` | `/api/webhooks/:orgId/:workflowId/:key` | Rate-limited public webhook trigger ingress |
| `POST` | `/api/ai/generate-workflow` | Rate-limited Gemini draft generation (server-side) |
| `GET` | `/api/outbox` | List email outbox entries and active `smtpMode` |
| `POST` | `/api/outbox/:id/retry` | Manually retry an outbox email delivery |
| `GET/POST` | `/api/integrations` | Manage AES-256-GCM encrypted integration credentials |
| `POST` | `/api/integrations/:id/test` | Verify integration URL with DNS-resolving SSRF guard |
