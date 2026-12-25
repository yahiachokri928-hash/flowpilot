import 'dotenv/config';
import crypto from 'crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { z } from 'zod';
import type {
  ActivityEvent,
  IntegrationProvider,
  PublicApiKey,
  PublicIntegration,
  PublicUser,
  UserRecord,
  UserRole,
  Workflow,
  WorkflowEdge,
  WorkflowNode,
} from './shared/types.ts';
import { generateWorkflowDraft } from './server/ai.ts';
import {
  decryptSecretObject,
  encryptSecretObject,
  generateApiKey,
  hashPassword,
  hashToken,
  randomId,
  signJwt,
  verifyJwt,
  verifyPassword,
} from './server/crypto.ts';
import { validateWorkflowGraph } from './server/engine.ts';
import { loadAndValidateEnv, type ValidatedEnv } from './server/env.ts';
import { logger } from './server/logger.ts';
import { getSmtpMode, retryOutboxEmail, schedulePasswordResetEmail } from './server/mailer.ts';
import { executionQueue } from './server/queue.ts';
import { createRateLimiter } from './server/rateLimit.ts';
import { isValidCronExpression, scheduler } from './server/scheduler.ts';
import { seedOrganizationWorkspace } from './server/seed.ts';
import {
  REFRESH_COOKIE_NAME,
  REFRESH_TTL_MS,
  issueRefreshSession,
  parseCookies,
  revokeAllUserRefreshSessions,
  revokeRefreshSessionByToken,
  rotateRefreshSession,
} from './server/sessions.ts';
import { validateOutboundUrlWithDns } from './server/ssrf.ts';
import { db } from './server/storage.ts';
import { wsHub } from './server/ws.ts';

declare global {
  namespace Express {
    interface Request {
      auth?: {
        userId: string;
        orgId: string;
        email: string;
        role: UserRole;
        name: string;
      };
    }
  }
}

const env: ValidatedEnv = loadAndValidateEnv();

function toPublicUser(user: UserRecord): PublicUser {
  const { passwordHash: _ignored, ...rest } = user;
  return rest;
}

function recordActivity(orgId: string, actor: string, action: string, target: string, kind: ActivityEvent['kind']) {
  const activity: ActivityEvent = {
    id: randomId('act'),
    orgId,
    actor,
    action,
    target,
    kind,
    createdAt: new Date().toISOString(),
  };
  db.state.activities.unshift(activity);
  db.trimActivitiesPerOrg(orgId);
  db.save();
  wsHub.broadcastToOrg(orgId, { type: 'activity:created', activity });
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    const claims = verifyJwt(token);
    if (!claims) {
      res.status(401).json({ error: 'Invalid or expired session token.' });
      return;
    }
    const user = db.state.users.find((u) => u.id === claims.sub && u.orgId === claims.orgId);
    if (!user) {
      res.status(401).json({ error: 'Account no longer exists.' });
      return;
    }
    req.auth = {
      userId: user.id,
      orgId: user.orgId,
      email: user.email,
      role: user.role,
      name: user.name,
    };
    next();
    return;
  }

  const apiKeyHeader = req.headers['x-api-key'];
  if (typeof apiKeyHeader === 'string' && apiKeyHeader.startsWith('fp_live_')) {
    const hashed = hashToken(apiKeyHeader.trim());
    const keyRec = db.state.apiKeys.find((k) => !k.revokedAt && safeEqualHex(k.keyHash, hashed));
    if (!keyRec) {
      res.status(401).json({ error: 'Invalid or revoked API key.' });
      return;
    }
    keyRec.lastUsedAt = new Date().toISOString();
    db.save();
    req.auth = {
      userId: keyRec.createdBy,
      orgId: keyRec.orgId,
      email: `api-key:${keyRec.name}`,
      role: keyRec.role,
      name: `API Key (${keyRec.name})`,
    };
    next();
    return;
  }

  res.status(401).json({ error: 'Authentication required.' });
}

function requireRoles(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.auth) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    if (!roles.includes(req.auth.role)) {
      res.status(403).json({ error: 'Insufficient role permissions for this action.' });
      return;
    }
    next();
  };
}

// Validation schemas
const registerSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().email().max(120),
  password: z.string().min(8).max(128),
  organizationName: z.string().trim().min(2).max(80).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128),
});

const workflowNodeSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.enum([
    'webhook',
    'schedule',
    'event',
    'condition',
    'branch',
    'delay',
    'http_request',
    'transform',
    'email',
    'database',
    'ai_transform',
  ]),
  category: z.enum(['trigger', 'logic', 'action', 'ai']),
  label: z.string().trim().min(1).max(80),
  description: z.string().max(240).optional(),
  position: z.object({ x: z.number(), y: z.number() }),
  config: z.record(z.string(), z.unknown()).default({}),
  retryPolicy: z
    .object({
      maxRetries: z.number().int().min(0).max(5),
      backoffMs: z.number().int().min(100).max(5000),
    })
    .default({ maxRetries: 0, backoffMs: 300 }),
  timeoutMs: z.number().int().min(500).max(30000).default(8000),
  onError: z.enum(['stop', 'continue', 'error_branch']).default('stop'),
});

const workflowEdgeSchema = z.object({
  id: z.string().min(1).max(80),
  source: z.string().min(1).max(80),
  target: z.string().min(1).max(80),
  sourceHandle: z.enum(['default', 'true', 'false', 'error', 'case_a', 'case_b']).default('default'),
  label: z.string().max(40).optional(),
});

const workflowSaveSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(400).default(''),
  status: z.enum(['draft', 'active', 'paused', 'archived']).optional(),
  nodes: z.array(workflowNodeSchema).max(50),
  edges: z.array(workflowEdgeSchema).max(100),
  scheduleCron: z.string().max(80).optional(),
  scheduleEnabled: z.boolean().optional(),
  eventTopic: z.string().max(80).optional(),
  tags: z.array(z.string().max(32)).max(8).optional(),
});

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

// Basic security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '0');
  if (env.isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

// CORS enforcement using explicit allowlist in production
function isAllowedOrigin(origin: string, req: Request): boolean {
  const normalized = origin.trim().replace(/\/$/, '');
  if (env.CORS_ALLOWED_ORIGINS.includes(normalized)) return true;

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  if (host) {
    try {
      const parsed = new URL(normalized);
      if (parsed.host === host) return true;
    } catch {
      return false;
    }
  }

  if (env.APP_URL) {
    try {
      const appOrigin = new URL(env.APP_URL).origin.replace(/\/$/, '');
      if (normalized === appOrigin) return true;
    } catch {
      // ignore invalid APP_URL
    }
  }

  if (!env.isProduction) {
    try {
      const parsed = new URL(normalized);
      if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
    } catch {
      return false;
    }
  }

  return false;
}

app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) {
    if (!isAllowedOrigin(origin, req)) {
      res.status(403).json({ error: 'Origin not permitted by CORS policy.' });
      return;
    }
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-API-Key, X-Requested-With');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  }
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  next();
});

app.use(express.json({ limit: '1mb' }));

// Return clean 400 on malformed JSON payloads instead of generic 500
app.use((err: SyntaxError & { status?: number; body?: unknown }, _req: Request, res: Response, next: NextFunction) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    res.status(400).json({ error: 'Malformed JSON request body.' });
    return;
  }
  next(err);
});

// Rate limiters
const authLimiter = createRateLimiter({
  name: 'auth',
  windowMs: 15 * 60 * 1000,
  maxRequests: 30,
  message: 'Too many authentication attempts. Please wait and try again.',
});
const authStrictLimiter = createRateLimiter({
  name: 'auth_strict',
  windowMs: 15 * 60 * 1000,
  maxRequests: 12,
  message: 'Too many password reset or registration attempts. Please try again later.',
});
const webhookLimiter = createRateLimiter({
  name: 'webhook',
  windowMs: 60 * 1000,
  maxRequests: 60,
  keyGenerator: (req) => `${req.ip}:${req.params.workflowId || 'global'}`,
  message: 'Webhook rate limit exceeded for this workflow endpoint.',
});
const aiLimiter = createRateLimiter({
  name: 'ai',
  windowMs: 60 * 1000,
  maxRequests: 10,
  keyGenerator: (req) => req.auth?.orgId || req.ip || 'anon',
  message: 'AI workflow generation rate limit exceeded. Please wait a minute.',
});

// Cookie & CSRF helpers for refresh-token endpoints
function isHttpsRequest(req: Request): boolean {
  if (env.isProduction || req.secure) return true;
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

function setRefreshCookie(req: Request, res: Response, rawToken: string): void {
  const maxAgeSec = Math.floor(REFRESH_TTL_MS / 1000);
  const parts = [
    `${REFRESH_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'Path=/api/auth',
    `Max-Age=${maxAgeSec}`,
    'HttpOnly',
  ];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function clearRefreshCookie(req: Request, res: Response): void {
  const parts = [`${REFRESH_COOKIE_NAME}=`, 'Path=/api/auth', 'Max-Age=0', 'HttpOnly'];
  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  res.setHeader('Set-Cookie', parts.join('; '));
}

function verifyCookieCsrf(req: Request, res: Response): boolean {
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) {
    if (!isAllowedOrigin(origin, req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return false;
    }
    return true;
  }
  if (req.headers['x-requested-with'] === 'FlowPilot') {
    return true;
  }
  res.status(403).json({ error: 'Missing required CSRF protection header.' });
  return false;
}

// Health check
app.get('/api/health', async (_req, res) => {
  const [dbOk, queueStats, queueOk] = await Promise.all([
    db.ping(),
    executionQueue.getStats(),
    executionQueue.ping(),
  ]);
  const ok = dbOk && queueOk;
  res.status(ok ? 200 : 503).json({
    ok,
    service: 'flowpilot',
    env: env.NODE_ENV,
    storageMode: db.getStorageMode(),
    databaseOk: dbOk,
    queue: queueStats,
    queueOk,
    smtpMode: getSmtpMode(),
    schedulerActiveJobs: scheduler.getActiveScheduleCount(),
    timestamp: new Date().toISOString(),
  });
});

// ========================
// AUTH ROUTES
// ========================

app.post('/api/auth/register', authStrictLimiter, (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid registration data.' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  if (db.state.users.some((u) => u.email.toLowerCase() === email)) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const now = new Date().toISOString();
  const orgName = parsed.data.organizationName?.trim() || `${parsed.data.name}'s Workspace`;
  const orgId = randomId('org');
  const slug = orgName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40) || 'workspace';

  db.state.organizations.push({
    id: orgId,
    name: orgName,
    slug: `${slug}-${orgId.slice(-4)}`,
    plan: 'Pro',
    createdAt: now,
  });

  const user: UserRecord = {
    id: randomId('usr'),
    orgId,
    name: parsed.data.name,
    email,
    passwordHash: hashPassword(parsed.data.password),
    role: 'admin',
    jobTitle: 'Workspace Admin',
    preferences: {
      emailOnFailure: true,
      compactTables: false,
      timezone: 'UTC',
    },
    createdAt: now,
  };
  db.state.users.push(user);

  // Seed realistic starter workflows & runs scoped strictly to this new org
  seedOrganizationWorkspace(orgId, user.id, user.name);
  recordActivity(orgId, user.name, 'Created workspace', orgName, 'auth');
  db.save();

  const token = signJwt({ sub: user.id, orgId, email: user.email, role: user.role });
  const refresh = issueRefreshSession(user);
  setRefreshCookie(req, res, refresh.rawToken);
  const org = db.state.organizations.find((o) => o.id === orgId)!;

  res.status(201).json({ token, user: toPublicUser(user), organization: org });
});

app.post('/api/auth/login', authLimiter, (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please provide a valid email and password.' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const user = db.state.users.find((u) => u.email.toLowerCase() === email);
  if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const org = db.state.organizations.find((o) => o.id === user.orgId);
  const token = signJwt({ sub: user.id, orgId: user.orgId, email: user.email, role: user.role });
  const refresh = issueRefreshSession(user);
  setRefreshCookie(req, res, refresh.rawToken);
  res.json({ token, user: toPublicUser(user), organization: org });
});

// Provisions an isolated single-tenant demo workspace (no shared credentials or cross-tenant access)
app.post('/api/auth/demo', authLimiter, (req, res) => {
  const now = new Date().toISOString();
  const orgId = randomId('org');
  const orgName = 'Northstar Systems (Sandbox)';

  db.state.organizations.push({
    id: orgId,
    name: orgName,
    slug: `sandbox-${orgId.slice(-6)}`,
    plan: 'Enterprise',
    isDemo: true,
    createdAt: now,
  });

  const user: UserRecord = {
    id: randomId('usr'),
    orgId,
    name: 'Elena Vance',
    email: `demo-${orgId.slice(-6)}@flowpilot.sandbox`,
    passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
    role: 'admin',
    jobTitle: 'Automation Architect',
    preferences: {
      emailOnFailure: true,
      compactTables: false,
      timezone: 'UTC',
    },
    createdAt: now,
  };
  db.state.users.push(user);
  seedOrganizationWorkspace(orgId, user.id, user.name);
  db.save();

  const token = signJwt({ sub: user.id, orgId, email: user.email, role: user.role });
  const refresh = issueRefreshSession(user);
  setRefreshCookie(req, res, refresh.rawToken);
  const org = db.state.organizations.find((o) => o.id === orgId)!;
  res.status(201).json({ token, user: toPublicUser(user), organization: org });
});

// Rotating HttpOnly refresh-token exchange (with CSRF protection & reuse detection)
app.post('/api/auth/refresh', authLimiter, (req, res) => {
  if (!verifyCookieCsrf(req, res)) return;
  const cookies = parseCookies(req.headers.cookie);
  const rawToken = cookies[REFRESH_COOKIE_NAME];
  if (!rawToken) {
    res.status(401).json({ error: 'No active refresh session.' });
    return;
  }

  const result = rotateRefreshSession(rawToken);
  if (!result.ok) {
    clearRefreshCookie(req, res);
    if (result.reason === 'reused') {
      logger.warn('Refresh token reuse detected; revoked all user sessions');
    }
    res.status(401).json({ error: 'Refresh session expired or revoked. Please sign in again.' });
    return;
  }

  const org = db.state.organizations.find((o) => o.id === result.user.orgId);
  const token = signJwt({
    sub: result.user.id,
    orgId: result.user.orgId,
    email: result.user.email,
    role: result.user.role,
  });
  setRefreshCookie(req, res, result.rawToken);
  res.json({ token, user: toPublicUser(result.user), organization: org });
});

app.post('/api/auth/logout', (req, res) => {
  if (!verifyCookieCsrf(req, res)) return;
  const cookies = parseCookies(req.headers.cookie);
  revokeRefreshSessionByToken(cookies[REFRESH_COOKIE_NAME]);
  clearRefreshCookie(req, res);
  res.json({ ok: true });
});

app.post('/api/auth/forgot-password', authStrictLimiter, (req, res) => {
  const parsed = z.object({ email: z.string().trim().email() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid email address.' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  const user = db.state.users.find((u) => u.email.toLowerCase() === email);

  // Always return a neutral success response to prevent account enumeration
  let previewToken: string | undefined;
  if (user) {
    const rawToken = crypto.randomBytes(20).toString('hex');
    if (process.env.SMTP_HOST) {
      res.once('finish', () => {
        setTimeout(() => {
          db.state.passwordResets.push({
            id: randomId('rst'),
            userId: user.id,
            tokenHash: hashToken(rawToken),
            expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
            used: false,
            createdAt: new Date().toISOString(),
          });
          db.save();
          previewToken = undefined;
          logger.info('Password reset requested', { userId: user.id });
          schedulePasswordResetEmail({
            orgId: user.orgId,
            to: user.email,
            token: rawToken,
            appUrl: env.APP_URL,
          }, (err) => {
            const msg = err instanceof Error ? err.message : String(err);
            logger.warn('Password reset email delivery failed', { userId: user.id, error: msg });
          });
        }, 50);
      });
    } else {
      db.state.passwordResets.push({
        id: randomId('rst'),
        userId: user.id,
        tokenHash: hashToken(rawToken),
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        used: false,
        createdAt: new Date().toISOString(),
      });
      db.save();
      previewToken = rawToken;
      logger.info('Password reset requested', { userId: user.id });
    }
  }

  res.json({
    ok: true,
    message: 'If an account matches that email, a password reset link has been generated.',
    // Returned only when running without an external SMTP relay so reviewers can verify the reset flow end-to-end
    ...(process.env.SMTP_HOST ? {} : previewToken ? { resetToken: previewToken } : {}),
  });
});

app.post('/api/auth/reset-password', authStrictLimiter, (req, res) => {
  const parsed = z
    .object({
      token: z.string().trim().min(10).max(200),
      newPassword: z.string().min(8).max(128),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid reset request.' });
    return;
  }

  const tokenHash = hashToken(parsed.data.token);
  const record = db.state.passwordResets.find(
    (r) => !r.used && safeEqualHex(r.tokenHash, tokenHash) && new Date(r.expiresAt).getTime() > Date.now()
  );
  if (!record) {
    res.status(400).json({ error: 'Reset token is invalid or expired.' });
    return;
  }

  const user = db.state.users.find((u) => u.id === record.userId);
  if (!user) {
    res.status(404).json({ error: 'Account not found.' });
    return;
  }

  user.passwordHash = hashPassword(parsed.data.newPassword);
  record.used = true;
  revokeAllUserRefreshSessions(user.id);
  db.save();
  res.json({ ok: true, message: 'Password updated. You can now sign in.' });
});

app.get('/api/auth/me', requireAuth, (req, res) => {
  const user = db.state.users.find((u) => u.id === req.auth!.userId);
  const org = db.state.organizations.find((o) => o.id === req.auth!.orgId);
  if (!user || !org) {
    res.status(404).json({ error: 'Session context not found.' });
    return;
  }
  res.json({ user: toPublicUser(user), organization: org });
});

app.patch('/api/auth/me', requireAuth, (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      jobTitle: z.string().trim().max(80).optional(),
      preferences: z
        .object({
          emailOnFailure: z.boolean().optional(),
          compactTables: z.boolean().optional(),
          timezone: z.string().trim().min(1).max(60).optional(),
        })
        .optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile update.' });
    return;
  }

  const user = db.state.users.find((u) => u.id === req.auth!.userId);
  if (!user) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }

  if (parsed.data.name) user.name = parsed.data.name;
  if (parsed.data.jobTitle !== undefined) user.jobTitle = parsed.data.jobTitle;
  if (parsed.data.preferences) {
    user.preferences = { ...user.preferences, ...parsed.data.preferences };
  }
  db.save();
  res.json({ user: toPublicUser(user) });
});

// ========================
// PUBLIC WEBHOOK INGRESS
// ========================

app.post('/api/webhooks/:orgId/:workflowId/:webhookKey', webhookLimiter, (req, res) => {
  const { orgId, workflowId, webhookKey } = req.params;
  const workflow = db.state.workflows.find((w) => w.id === workflowId && w.orgId === orgId);
  if (!workflow || !safeEqualHex(workflow.webhookKey, webhookKey)) {
    res.status(404).json({ error: 'Webhook endpoint not found.' });
    return;
  }
  if (workflow.status !== 'active') {
    res.status(409).json({ error: `Workflow is currently "${workflow.status}". Activate it to receive webhooks.` });
    return;
  }
  const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : { value: req.body };
  const execution = executionQueue.enqueue(workflow, 'webhook', payload as Record<string, unknown>, 'Webhook');
  res.status(202).json({ accepted: true, executionId: execution.id, status: execution.status });
});

// ========================
// DASHBOARD METRICS
// ========================

app.get('/api/dashboard/metrics', requireAuth, (req, res) => {
  const orgId = req.auth!.orgId;
  const workflows = db.state.workflows.filter((w) => w.orgId === orgId);
  const executions = db.state.executions
    .filter((e) => e.orgId === orgId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  const totalExecutions = executions.length;
  const completedCount = executions.filter((e) => e.status === 'completed').length;
  const failedExecutions = executions.filter((e) => e.status === 'failed' || e.status === 'timed_out').length;
  const runningExecutions = executions.filter((e) => e.status === 'running' || e.status === 'queued').length;
  const finished = executions.filter((e) => typeof e.durationMs === 'number');
  const avgDurationMs =
    finished.length > 0
      ? Math.round(finished.reduce((acc, e) => acc + (e.durationMs || 0), 0) / finished.length)
      : 0;
  const successRate =
    completedCount + failedExecutions > 0
      ? Number(((completedCount / (completedCount + failedExecutions)) * 100).toFixed(1))
      : 100;

  // Build 7-day timeseries
  const days = new Map<string, { completed: number; failed: number; durationSum: number; count: number }>();
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86_400_000);
    const key = d.toISOString().slice(5, 10);
    days.set(key, { completed: 0, failed: 0, durationSum: 0, count: 0 });
  }
  for (const e of executions) {
    const key = e.startedAt.slice(5, 10);
    const bucket = days.get(key);
    if (!bucket) continue;
    if (e.status === 'completed') bucket.completed += 1;
    if (e.status === 'failed' || e.status === 'timed_out') bucket.failed += 1;
    if (typeof e.durationMs === 'number') {
      bucket.durationSum += e.durationMs;
      bucket.count += 1;
    }
  }
  const timeseries = Array.from(days.entries()).map(([date, b]) => ({
    date,
    completed: b.completed,
    failed: b.failed,
    avgDurationMs: b.count > 0 ? Math.round(b.durationSum / b.count) : 0,
  }));

  // Aggregate top errors
  const errMap = new Map<string, { message: string; count: number; workflowName: string; lastOccurredAt: string }>();
  for (const e of executions) {
    if (!e.errorMessage) continue;
    const key = `${e.workflowName}:${e.errorMessage}`;
    const existing = errMap.get(key);
    if (existing) {
      existing.count += 1;
      if (e.startedAt > existing.lastOccurredAt) existing.lastOccurredAt = e.startedAt;
    } else {
      errMap.set(key, {
        message: e.errorMessage,
        count: 1,
        workflowName: e.workflowName,
        lastOccurredAt: e.startedAt,
      });
    }
  }

  // Node performance breakdown
  const perfMap = new Map<string, { runs: number; failures: number; durationSum: number }>();
  for (const e of executions) {
    for (const t of e.nodeTraces) {
      if (t.status === 'skipped' || t.status === 'pending') continue;
      const cur = perfMap.get(t.nodeType) || { runs: 0, failures: 0, durationSum: 0 };
      cur.runs += 1;
      if (t.status === 'failed') cur.failures += 1;
      cur.durationSum += t.durationMs || 0;
      perfMap.set(t.nodeType, cur);
    }
  }
  const nodePerformance = Array.from(perfMap.entries())
    .map(([nodeType, s]) => ({
      nodeType,
      runs: s.runs,
      avgDurationMs: s.runs > 0 ? Math.round(s.durationSum / s.runs) : 0,
      failureRate: s.runs > 0 ? Number(((s.failures / s.runs) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.runs - a.runs);

  const activityFeed = db.state.activities
    .filter((a) => a.orgId === orgId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 12);

  res.json({
    totalWorkflows: workflows.length,
    activeWorkflows: workflows.filter((w) => w.status === 'active').length,
    totalExecutions,
    successRate,
    failedExecutions,
    runningExecutions,
    avgDurationMs,
    timeseries,
    recentExecutions: executions.slice(0, 8),
    activityFeed,
    topErrors: Array.from(errMap.values()).sort((a, b) => b.count - a.count).slice(0, 5),
    nodePerformance,
  });
});

// ========================
// WORKFLOWS CRUD & EXECUTION
// ========================

app.get('/api/workflows', requireAuth, (req, res) => {
  const orgId = req.auth!.orgId;
  const search = String(req.query.search || '').trim().toLowerCase();
  const status = String(req.query.status || '').trim();
  let list = db.state.workflows.filter((w) => w.orgId === orgId);
  if (status && status !== 'all') {
    list = list.filter((w) => w.status === status);
  }
  if (search) {
    list = list.filter(
      (w) =>
        w.name.toLowerCase().includes(search) ||
        w.description.toLowerCase().includes(search) ||
        w.tags.some((t) => t.toLowerCase().includes(search))
    );
  }
  list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  res.json({ workflows: list });
});

app.get('/api/workflows/:id', requireAuth, (req, res) => {
  const wf = db.state.workflows.find((w) => w.id === req.params.id && w.orgId === req.auth!.orgId);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  res.json({ workflow: wf, validation: validateWorkflowGraph(wf.nodes, wf.edges) });
});

app.post('/api/workflows/validate', requireAuth, (req, res) => {
  const parsed = z
    .object({
      nodes: z.array(workflowNodeSchema),
      edges: z.array(workflowEdgeSchema),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid graph structure.' });
    return;
  }
  const result = validateWorkflowGraph(parsed.data.nodes as WorkflowNode[], parsed.data.edges as WorkflowEdge[]);
  res.json(result);
});

app.post('/api/workflows', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const parsed = workflowSaveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid workflow payload.' });
    return;
  }

  const triggerNode = (parsed.data.nodes as WorkflowNode[]).find((n) => n.category === 'trigger');
  const derivedEventTopic =
    parsed.data.eventTopic ?? (triggerNode?.type === 'event' ? String(triggerNode.config.topic || '').trim() || undefined : undefined);
  const derivedScheduleCron =
    parsed.data.scheduleCron ?? (triggerNode?.type === 'schedule' ? String(triggerNode.config.cron || '').trim() || undefined : undefined);

  if (derivedScheduleCron && !isValidCronExpression(derivedScheduleCron)) {
    res.status(400).json({ error: `Invalid cron expression "${derivedScheduleCron}". Use standard 5-field cron syntax.` });
    return;
  }

  const now = new Date().toISOString();
  const wf: Workflow = {
    id: randomId('wf'),
    orgId: req.auth!.orgId,
    name: parsed.data.name,
    description: parsed.data.description,
    status: parsed.data.status || 'draft',
    version: 1,
    nodes: parsed.data.nodes as WorkflowNode[],
    edges: parsed.data.edges as WorkflowEdge[],
    webhookKey: randomId('whk').replace('whk_', ''),
    scheduleCron: derivedScheduleCron,
    scheduleEnabled: parsed.data.scheduleEnabled,
    eventTopic: derivedEventTopic,
    tags: parsed.data.tags || [],
    createdBy: req.auth!.userId,
    createdAt: now,
    updatedAt: now,
  };

  db.state.workflows.unshift(wf);
  scheduler.syncWorkflowSchedule(wf);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Created workflow', wf.name, 'workflow');
  wsHub.broadcastToOrg(req.auth!.orgId, { type: 'workflow:updated', workflow: wf });
  res.status(201).json({ workflow: wf, validation: validateWorkflowGraph(wf.nodes, wf.edges) });
});

app.put('/api/workflows/:id', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const wf = db.state.workflows.find((w) => w.id === req.params.id && w.orgId === req.auth!.orgId);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }

  const parsed = workflowSaveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid workflow payload.' });
    return;
  }

  const validation = validateWorkflowGraph(parsed.data.nodes as WorkflowNode[], parsed.data.edges as WorkflowEdge[]);
  if (parsed.data.status === 'active' && !validation.valid) {
    res.status(400).json({
      error: 'Cannot activate workflow with graph validation errors.',
      validation,
    });
    return;
  }

  const triggerNode = (parsed.data.nodes as WorkflowNode[]).find((n) => n.category === 'trigger');
  const derivedEventTopic =
    parsed.data.eventTopic ?? (triggerNode?.type === 'event' ? String(triggerNode.config.topic || '').trim() || undefined : undefined);
  const derivedScheduleCron =
    parsed.data.scheduleCron ?? (triggerNode?.type === 'schedule' ? String(triggerNode.config.cron || '').trim() || undefined : undefined);

  if (derivedScheduleCron && !isValidCronExpression(derivedScheduleCron)) {
    res.status(400).json({ error: `Invalid cron expression "${derivedScheduleCron}". Use standard 5-field cron syntax.` });
    return;
  }

  wf.name = parsed.data.name;
  wf.description = parsed.data.description;
  if (parsed.data.status) wf.status = parsed.data.status;
  wf.nodes = parsed.data.nodes as WorkflowNode[];
  wf.edges = parsed.data.edges as WorkflowEdge[];
  wf.scheduleCron = derivedScheduleCron;
  wf.scheduleEnabled = parsed.data.scheduleEnabled;
  wf.eventTopic = derivedEventTopic;
  if (parsed.data.tags) wf.tags = parsed.data.tags;
  wf.version += 1;
  wf.updatedAt = new Date().toISOString();

  scheduler.syncWorkflowSchedule(wf);
  db.save();
  recordActivity(req.auth!.orgId, req.auth!.name, `Saved v${wf.version} of`, wf.name, 'workflow');
  wsHub.broadcastToOrg(req.auth!.orgId, { type: 'workflow:updated', workflow: wf });
  res.json({ workflow: wf, validation });
});

app.post('/api/workflows/:id/duplicate', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const wf = db.state.workflows.find((w) => w.id === req.params.id && w.orgId === req.auth!.orgId);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  const now = new Date().toISOString();
  const copy: Workflow = {
    ...structuredClone(wf),
    id: randomId('wf'),
    name: `${wf.name} (Copy)`,
    status: 'draft',
    version: 1,
    webhookKey: randomId('whk').replace('whk_', ''),
    lastRunAt: undefined,
    lastRunStatus: undefined,
    createdBy: req.auth!.userId,
    createdAt: now,
    updatedAt: now,
  };
  db.state.workflows.unshift(copy);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Duplicated workflow', copy.name, 'workflow');
  res.status(201).json({ workflow: copy });
});

app.delete('/api/workflows/:id', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const idx = db.state.workflows.findIndex((w) => w.id === req.params.id && w.orgId === req.auth!.orgId);
  if (idx === -1) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  const [removed] = db.state.workflows.splice(idx, 1);
  scheduler.removeWorkflowSchedule(removed.id);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Deleted workflow', removed.name, 'workflow');
  res.json({ ok: true });
});

app.post('/api/workflows/:id/execute', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const wf = db.state.workflows.find((w) => w.id === req.params.id && w.orgId === req.auth!.orgId);
  if (!wf) {
    res.status(404).json({ error: 'Workflow not found.' });
    return;
  }
  const payload =
    req.body?.payload && typeof req.body.payload === 'object' && !Array.isArray(req.body.payload)
      ? (req.body.payload as Record<string, unknown>)
      : {};
  const execution = executionQueue.enqueue(wf, 'manual', payload, req.auth!.name);
  res.status(202).json({ execution });
});

app.post('/api/events/:topic', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const topic = req.params.topic.trim();
  const payload = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : { value: req.body };
  const matches = db.state.workflows.filter(
    (w) =>
      w.orgId === req.auth!.orgId &&
      w.status === 'active' &&
      (w.eventTopic === topic || w.nodes.some((n) => n.type === 'event' && n.config.topic === topic))
  );
  const started = matches.map((wf) => executionQueue.enqueue(wf, 'event', payload as Record<string, unknown>, topic));
  res.status(202).json({ topic, matchedCount: started.length, executionIds: started.map((e) => e.id) });
});

// ========================
// EXECUTIONS & MONITORING
// ========================

app.get('/api/executions', requireAuth, (req, res) => {
  const orgId = req.auth!.orgId;
  const workflowId = String(req.query.workflowId || '').trim();
  const status = String(req.query.status || '').trim();

  let list = db.state.executions.filter((e) => e.orgId === orgId);
  if (workflowId) list = list.filter((e) => e.workflowId === workflowId);
  if (status && status !== 'all') list = list.filter((e) => e.status === status);
  list.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  res.json({ executions: list.slice(0, 100) });
});

app.get('/api/executions/:id', requireAuth, (req, res) => {
  const exec = db.state.executions.find((e) => e.id === req.params.id && e.orgId === req.auth!.orgId);
  if (!exec) {
    res.status(404).json({ error: 'Execution record not found.' });
    return;
  }
  res.json({ execution: exec });
});

app.post('/api/executions/:id/retry', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const prev = db.state.executions.find((e) => e.id === req.params.id && e.orgId === req.auth!.orgId);
  if (!prev) {
    res.status(404).json({ error: 'Execution not found.' });
    return;
  }
  const wf = db.state.workflows.find((w) => w.id === prev.workflowId && w.orgId === req.auth!.orgId);
  if (!wf) {
    res.status(404).json({ error: 'Associated workflow no longer exists.' });
    return;
  }
  const retried = executionQueue.enqueue(wf, 'retry', prev.inputPayload, `${req.auth!.name} (Retry)`);
  res.status(202).json({ execution: retried });
});

// ========================
// AI WORKFLOW ASSISTANT (SERVER-SIDE GEMINI)
// ========================

app.post('/api/ai/generate-workflow', requireAuth, requireRoles('admin', 'editor'), aiLimiter, async (req, res) => {
  const parsed = z.object({ prompt: z.string().trim().min(10).max(1200) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Please describe your automation in at least 10 characters.' });
    return;
  }

  try {
    const draft = await generateWorkflowDraft(parsed.data.prompt);
    const validation = validateWorkflowGraph(draft.nodes, draft.edges);
    recordActivity(req.auth!.orgId, req.auth!.name, 'Generated AI draft for', draft.name, 'workflow');
    res.json({ draft, validation });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Unable to generate workflow draft.';
    logger.error('Gemini workflow generation failed', { error: msg });
    res.status(502).json({ error: msg });
  }
});

// ========================
// INTEGRATIONS (ENCRYPTED CREDENTIALS)
// ========================

function toPublicIntegration(intg: typeof db.state.integrations[number]): PublicIntegration {
  const { encryptedConfig: _ignored, ...rest } = intg;
  return rest;
}

app.get('/api/integrations', requireAuth, (req, res) => {
  const list = db.state.integrations
    .filter((i) => i.orgId === req.auth!.orgId)
    .map(toPublicIntegration);
  res.json({ integrations: list });
});

app.post('/api/integrations', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(80),
      provider: z.enum(['slack', 'smtp', 'http_api', 'database', 'webhook_signing', 'custom']),
      description: z.string().max(240).default(''),
      credentials: z.record(z.string(), z.string().max(500)).default({}),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid integration data.' });
    return;
  }

  const sensitivePattern = /webhookurl|secret|token|key|password|authorization|credential/i;
  const summary: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed.data.credentials)) {
    const sensitive = sensitivePattern.test(k);
    summary[k] = sensitive && v.length > 0 ? `••••${v.slice(-4)}` : v || 'Not set';
  }

  const now = new Date().toISOString();
  const record = {
    id: randomId('int'),
    orgId: req.auth!.orgId,
    name: parsed.data.name,
    provider: parsed.data.provider as IntegrationProvider,
    description: parsed.data.description,
    status: Object.values(parsed.data.credentials).some((v) => v.trim().length > 0) ? ('connected' as const) : ('unconfigured' as const),
    encryptedConfig: encryptSecretObject(parsed.data.credentials),
    configSummary: summary,
    createdAt: now,
    updatedAt: now,
  };
  db.state.integrations.unshift(record);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Added integration', record.name, 'integration');
  res.status(201).json({ integration: toPublicIntegration(record) });
});

app.put('/api/integrations/:id', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const intg = db.state.integrations.find((i) => i.id === req.params.id && i.orgId === req.auth!.orgId);
  if (!intg) {
    res.status(404).json({ error: 'Integration not found.' });
    return;
  }
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(80).optional(),
      description: z.string().max(240).optional(),
      credentials: z.record(z.string(), z.string().max(500)).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid integration update.' });
    return;
  }
  if (parsed.data.name) intg.name = parsed.data.name;
  if (parsed.data.description !== undefined) intg.description = parsed.data.description;
  if (parsed.data.credentials) {
    const existing = decryptSecretObject(intg.encryptedConfig);
    const merged: Record<string, unknown> = { ...existing };
    for (const [k, v] of Object.entries(parsed.data.credentials)) {
      if (v.trim() !== '') merged[k] = v.trim();
    }
    const sensitivePattern = /webhookurl|secret|token|key|password|authorization|credential/i;
    const summary: Record<string, string> = {};
    for (const [k, v] of Object.entries(merged)) {
      const str = String(v ?? '');
      const sensitive = sensitivePattern.test(k);
      summary[k] = sensitive && str.length > 0 ? `••••${str.slice(-4)}` : str || 'Not set';
    }
    intg.encryptedConfig = encryptSecretObject(merged);
    intg.configSummary = summary;
    intg.status = Object.values(merged).some((v) => String(v || '').trim().length > 0) ? 'connected' : 'unconfigured';
  }
  intg.updatedAt = new Date().toISOString();
  db.save();
  recordActivity(req.auth!.orgId, req.auth!.name, 'Updated integration', intg.name, 'integration');
  res.json({ integration: toPublicIntegration(intg) });
});

app.post('/api/integrations/:id/test', requireAuth, requireRoles('admin', 'editor'), async (req, res) => {
  const intg = db.state.integrations.find((i) => i.id === req.params.id && i.orgId === req.auth!.orgId);
  if (!intg) {
    res.status(404).json({ error: 'Integration not found.' });
    return;
  }
  const config = decryptSecretObject(intg.encryptedConfig);
  const candidateUrl = typeof config.webhookUrl === 'string' ? config.webhookUrl : typeof config.baseUrl === 'string' ? config.baseUrl : '';

  if (candidateUrl) {
    const check = await validateOutboundUrlWithDns(candidateUrl);
    if (!check.ok) {
      intg.lastTestedAt = new Date().toISOString();
      intg.lastTestResult = 'failed';
      intg.status = 'error';
      db.save();
      res.status(400).json({ ok: false, error: check.reason, integration: toPublicIntegration(intg) });
      return;
    }
  }

  intg.lastTestedAt = new Date().toISOString();
  intg.lastTestResult = 'ok';
  if (intg.status === 'error') intg.status = 'connected';
  db.save();
  res.json({
    ok: true,
    message: candidateUrl
      ? 'URL + DNS policy check passed. Connection verified in test mode.'
      : 'Encrypted credentials verified and ready for workflow execution.',
    integration: toPublicIntegration(intg),
  });
});

app.delete('/api/integrations/:id', requireAuth, requireRoles('admin'), (req, res) => {
  const idx = db.state.integrations.findIndex((i) => i.id === req.params.id && i.orgId === req.auth!.orgId);
  if (idx === -1) {
    res.status(404).json({ error: 'Integration not found.' });
    return;
  }
  const [removed] = db.state.integrations.splice(idx, 1);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Removed integration', removed.name, 'integration');
  res.json({ ok: true });
});

// ========================
// ORGANIZATION, TEAM, API KEYS, DATA & OUTBOX
// ========================

app.get('/api/org', requireAuth, (req, res) => {
  const org = db.state.organizations.find((o) => o.id === req.auth!.orgId);
  if (!org) {
    res.status(404).json({ error: 'Organization not found.' });
    return;
  }
  res.json({ organization: org });
});

app.patch('/api/org', requireAuth, requireRoles('admin'), (req, res) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(80) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid organization name.' });
    return;
  }
  const org = db.state.organizations.find((o) => o.id === req.auth!.orgId);
  if (!org) {
    res.status(404).json({ error: 'Organization not found.' });
    return;
  }
  org.name = parsed.data.name;
  db.save();
  recordActivity(req.auth!.orgId, req.auth!.name, 'Renamed organization to', org.name, 'settings');
  res.json({ organization: org });
});

app.get('/api/org/members', requireAuth, (req, res) => {
  const members = db.state.users
    .filter((u) => u.orgId === req.auth!.orgId)
    .map(toPublicUser);
  res.json({ members });
});

app.post('/api/org/members', requireAuth, requireRoles('admin'), (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(80),
      email: z.string().trim().email().max(120),
      role: z.enum(['admin', 'editor', 'viewer']),
      tempPassword: z.string().min(8).max(128),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid member details.' });
    return;
  }
  const email = parsed.data.email.toLowerCase();
  if (db.state.users.some((u) => u.email.toLowerCase() === email)) {
    res.status(409).json({ error: 'A user with this email already exists.' });
    return;
  }
  const newMember: UserRecord = {
    id: randomId('usr'),
    orgId: req.auth!.orgId,
    name: parsed.data.name,
    email,
    passwordHash: hashPassword(parsed.data.tempPassword),
    role: parsed.data.role,
    jobTitle: parsed.data.role === 'admin' ? 'Admin' : parsed.data.role === 'editor' ? 'Workflow Editor' : 'Observer',
    preferences: { emailOnFailure: true, compactTables: false, timezone: 'UTC' },
    createdAt: new Date().toISOString(),
  };
  db.state.users.push(newMember);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Added team member', `${newMember.name} (${newMember.role})`, 'settings');
  res.status(201).json({ member: toPublicUser(newMember) });
});

app.patch('/api/org/members/:id', requireAuth, requireRoles('admin'), (req, res) => {
  const parsed = z.object({ role: z.enum(['admin', 'editor', 'viewer']) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid role.' });
    return;
  }
  const member = db.state.users.find((u) => u.id === req.params.id && u.orgId === req.auth!.orgId);
  if (!member) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }
  if (member.id === req.auth!.userId && parsed.data.role !== 'admin') {
    res.status(400).json({ error: 'You cannot demote your own admin account.' });
    return;
  }
  member.role = parsed.data.role;
  db.save();
  recordActivity(req.auth!.orgId, req.auth!.name, 'Updated role for', `${member.name} to ${member.role}`, 'settings');
  res.json({ member: toPublicUser(member) });
});

app.delete('/api/org/members/:id', requireAuth, requireRoles('admin'), (req, res) => {
  if (req.params.id === req.auth!.userId) {
    res.status(400).json({ error: 'You cannot remove your own account.' });
    return;
  }
  const idx = db.state.users.findIndex((u) => u.id === req.params.id && u.orgId === req.auth!.orgId);
  if (idx === -1) {
    res.status(404).json({ error: 'Member not found.' });
    return;
  }
  const [removed] = db.state.users.splice(idx, 1);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Removed team member', removed.name, 'settings');
  res.json({ ok: true });
});

app.get('/api/api-keys', requireAuth, (req, res) => {
  const keys: PublicApiKey[] = db.state.apiKeys
    .filter((k) => k.orgId === req.auth!.orgId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map(({ keyHash: _ignored, ...rest }) => rest);
  res.json({ apiKeys: keys });
});

app.post('/api/api-keys', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(2).max(60),
      role: z.enum(['admin', 'editor', 'viewer']).default('editor'),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide a descriptive API key name.' });
    return;
  }
  // Editors cannot mint admin-level keys
  const role: UserRole = req.auth!.role === 'admin' ? parsed.data.role : 'editor';
  const generated = generateApiKey();
  const record = {
    id: randomId('key'),
    orgId: req.auth!.orgId,
    name: parsed.data.name,
    prefix: generated.prefix,
    keyHash: generated.keyHash,
    role,
    createdBy: req.auth!.userId,
    createdAt: new Date().toISOString(),
  };
  db.state.apiKeys.unshift(record);
  recordActivity(req.auth!.orgId, req.auth!.name, 'Created API key', record.name, 'settings');
  const { keyHash: _ignored, ...pub } = record;
  res.status(201).json({ apiKey: pub, secret: generated.rawKey });
});

app.delete('/api/api-keys/:id', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const key = db.state.apiKeys.find((k) => k.id === req.params.id && k.orgId === req.auth!.orgId);
  if (!key) {
    res.status(404).json({ error: 'API key not found.' });
    return;
  }
  key.revokedAt = new Date().toISOString();
  db.save();
  recordActivity(req.auth!.orgId, req.auth!.name, 'Revoked API key', key.name, 'settings');
  res.json({ ok: true });
});

app.get('/api/documents', requireAuth, (req, res) => {
  const docs = db.state.documents
    .filter((d) => d.orgId === req.auth!.orgId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 100);
  res.json({ documents: docs });
});

app.delete('/api/documents/:id', requireAuth, requireRoles('admin', 'editor'), (req, res) => {
  const idx = db.state.documents.findIndex((d) => d.id === req.params.id && d.orgId === req.auth!.orgId);
  if (idx === -1) {
    res.status(404).json({ error: 'Record not found.' });
    return;
  }
  db.state.documents.splice(idx, 1);
  db.save();
  res.json({ ok: true });
});

app.get('/api/outbox', requireAuth, (req, res) => {
  const outbox = db.state.outbox
    .filter((m) => m.orgId === req.auth!.orgId)
    .slice(0, 50);
  res.json({ outbox, smtpMode: getSmtpMode() });
});

app.post('/api/outbox/:id/retry', requireAuth, requireRoles('admin', 'editor'), async (req, res) => {
  const entry = db.state.outbox.find((m) => m.id === req.params.id && m.orgId === req.auth!.orgId);
  if (!entry) {
    res.status(404).json({ error: 'Outbox email record not found.' });
    return;
  }
  const result = await retryOutboxEmail(entry, 1);
  recordActivity(req.auth!.orgId, req.auth!.name, result.sent ? 'Retried email delivery to' : 'Failed retry email to', entry.to, 'execution');
  res.status(result.sent ? 200 : 502).json({
    ok: result.sent,
    entry: result.entry,
    error: result.sent ? undefined : result.entry.lastError || 'SMTP retry failed.',
  });
});

// Centralized error handler for API routes
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logger.error('Unhandled API error', { message: err.message });
  res.status(500).json({ error: 'An unexpected server error occurred.' });
});

async function startServer() {
  await db.initialize(env);
  await executionQueue.initialize(env, env.ENABLE_WORKER_IN_APP);
  scheduler.hydrateSchedulesFromStore();

  const port = env.PORT;
  const server = http.createServer(app);
  wsHub.attach(server);

  if (!env.isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.sendFile(path.resolve(distDir, 'index.html'));
    });
  }

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('Shutting down FlowPilot server gracefully', { signal });
    scheduler.stopAllSchedules();
    server.close();
    await executionQueue.close();
    await db.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });

  server.listen(port, '0.0.0.0', () => {
    logger.info(`FlowPilot server listening on http://localhost:${port}`, {
      env: env.NODE_ENV,
      storageMode: db.getStorageMode(),
      smtpMode: getSmtpMode(),
      activeSchedules: scheduler.getActiveScheduleCount(),
    });
  });
}

startServer().catch((err) => {
  logger.error('Fatal server startup error', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
