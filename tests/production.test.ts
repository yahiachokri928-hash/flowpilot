import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, beforeEach, afterEach } from 'node:test';
import type { UserRecord, Workflow } from '../shared/types.ts';
import { hashPassword } from '../server/crypto.ts';
import { runWorkflowExecution, createExecutionRecord } from '../server/engine.ts';
import { loadAndValidateEnv, resetEnvCacheForTests } from '../server/env.ts';
import {
  deliverPasswordResetEmail,
  deliverWorkflowEmail,
  retryOutboxEmail,
  schedulePasswordResetEmail,
  setMailTransportForTests,
} from '../server/mailer.ts';
import { createRateLimiter, resetRateLimitersForTests } from '../server/rateLimit.ts';
import { enqueueAfterPersistence } from '../server/queue.ts';
import { isValidCronExpression, scheduler } from '../server/scheduler.ts';
import {
  issueRefreshSession,
  parseCookies,
  revokeRefreshSessionByToken,
  rotateRefreshSession,
} from '../server/sessions.ts';
import { validateOutboundUrlWithDns } from '../server/ssrf.ts';
import { db } from '../server/storage.ts';

function makeTempStorePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowpilot-test-'));
  return path.join(dir, 'flowpilot.store.json');
}

function makeTestUser(orgId = 'org_prodtest'): UserRecord {
  return {
    id: `usr_${Math.random().toString(36).slice(2, 8)}`,
    orgId,
    name: 'Test Operator',
    email: 'op@flowpilot.test',
    passwordHash: hashPassword('StrongPass123!'),
    role: 'admin',
    preferences: { emailOnFailure: true, compactTables: false, timezone: 'UTC' },
    createdAt: new Date().toISOString(),
  };
}

function makeSimpleWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  const now = new Date().toISOString();
  return {
    id: `wf_${Math.random().toString(36).slice(2, 8)}`,
    orgId: 'org_prodtest',
    name: 'Production Test Flow',
    description: 'Verifies execution and persistence.',
    status: 'active',
    version: 1,
    webhookKey: 'whk_test',
    tags: [],
    createdBy: 'usr_1',
    createdAt: now,
    updatedAt: now,
    nodes: [
      {
        id: 'n_trig',
        type: 'webhook',
        category: 'trigger',
        label: 'Webhook',
        position: { x: 0, y: 0 },
        config: {},
        retryPolicy: { maxRetries: 0, backoffMs: 100 },
        timeoutMs: 3000,
        onError: 'stop',
      },
      {
        id: 'n_transform',
        type: 'transform',
        category: 'action',
        label: 'Transform',
        position: { x: 250, y: 0 },
        config: { mapping: { id: '{{trigger.id}}', ok: 'yes' } },
        retryPolicy: { maxRetries: 0, backoffMs: 100 },
        timeoutMs: 3000,
        onError: 'stop',
      },
    ],
    edges: [{ id: 'e1', source: 'n_trig', target: 'n_transform', sourceHandle: 'default' }],
    ...overrides,
  };
}

describe('Environment validation', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    for (const k of Object.keys(process.env)) {
      if (!(k in savedEnv)) delete process.env[k];
    }
    Object.assign(process.env, savedEnv);
    resetEnvCacheForTests();
  });

  it('aborts production startup when mandatory secrets, MongoDB, Redis, or CORS are missing', () => {
    resetEnvCacheForTests();
    process.env.NODE_ENV = 'production';
    delete process.env.JWT_SECRET;
    delete process.env.CREDENTIALS_KEY;
    delete process.env.MONGODB_URI;
    delete process.env.REDIS_URL;
    delete process.env.CORS_ALLOWED_ORIGINS;

    assert.throws(() => loadAndValidateEnv(), /Production startup aborted/);
  });

  it('succeeds in production when all required settings are valid', () => {
    resetEnvCacheForTests();
    process.env.NODE_ENV = 'production';
    process.env.JWT_SECRET = 'a'.repeat(40);
    process.env.CREDENTIALS_KEY = 'b'.repeat(40);
    process.env.MONGODB_URI = 'mongodb://mongo:27017/flowpilot';
    process.env.REDIS_URL = 'redis://redis:6379';
    process.env.CORS_ALLOWED_ORIGINS = 'https://app.example.com';

    const cfg = loadAndValidateEnv();
    assert.equal(cfg.isProduction, true);
    assert.deepEqual(cfg.CORS_ALLOWED_ORIGINS, ['https://app.example.com']);
  });

  it('refuses JSON file storage load when NODE_ENV=production', async () => {
    db.resetForTests();
    process.env.NODE_ENV = 'production';
    await assert.rejects(
      () =>
        db.initialize({
          NODE_ENV: 'production',
          isProduction: true,
          PORT: 3000,
          MONGODB_DB_NAME: 'flowpilot',
          CORS_ALLOWED_ORIGINS: ['https://app.example.com'],
          SMTP_PORT: 587,
          SMTP_SECURE: false,
          SMTP_FROM: 'no-reply@example.com',
          QUEUE_CONCURRENCY: 4,
          ENABLE_WORKER_IN_APP: true,
        }),
      /JSON storage fallback is disabled/
    );
  });
});

describe('Rate limiting', () => {
  beforeEach(() => resetRateLimitersForTests());

  it('allows requests up to max and returns 429 with Retry-After once exceeded', () => {
    const limiter = createRateLimiter({ name: 'unit_test', windowMs: 60_000, maxRequests: 2 });

    const call = () => {
      const headers: Record<string, string> = {};
      let statusCode = 200;
      let body: unknown = null;
      let nextCalled = false;

      limiter(
        { ip: '198.51.100.7', path: '/api/auth/login', params: {} } as never,
        {
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
          status: (code: number) => {
            statusCode = code;
            return {
              json: (payload: unknown) => {
                body = payload;
              },
            };
          },
        } as never,
        () => {
          nextCalled = true;
        }
      );
      return { headers, statusCode, body, nextCalled };
    };

    assert.equal(call().nextCalled, true);
    assert.equal(call().nextCalled, true);
    const blocked = call();
    assert.equal(blocked.nextCalled, false);
    assert.equal(blocked.statusCode, 429);
    assert.ok(Number(blocked.headers['Retry-After']) >= 1);
    assert.equal(blocked.headers['X-RateLimit-Remaining'], '0');
  });
});

describe('DNS-resolving SSRF guard', () => {
  it('blocks DNS rebinding to loopback, private RFC1918, metadata, and IPv6 loopback', async () => {
    const badIps = ['127.0.0.1', '10.0.0.5', '172.16.4.2', '192.168.1.9', '169.254.169.254', '::1'];
    for (const ip of badIps) {
      const res = await validateOutboundUrlWithDns('https://evil.example.com/hook', async () => [
        { address: ip, family: ip.includes(':') ? 6 : 4 },
      ]);
      assert.equal(res.ok, false, `Expected ${ip} to be blocked`);
    }
  });

  it('allows public DNS resolution', async () => {
    const res = await validateOutboundUrlWithDns('https://api.example.com/hook', async () => [
      { address: '93.184.216.34', family: 4 },
    ]);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.deepEqual(res.resolvedAddresses, ['93.184.216.34']);
    }
  });
});

describe('Refresh-token rotation & cookie parsing', () => {
  beforeEach(() => db.resetForTests());

  it('rotates opaque tokens and revokes all user sessions on reuse replay', () => {
    const user = makeTestUser();
    db.state.users.push(user);

    const first = issueRefreshSession(user);
    assert.ok(first.rawToken.startsWith('fpr_'));
    assert.notEqual(first.record.tokenHash, first.rawToken);

    const rotated = rotateRefreshSession(first.rawToken);
    assert.equal(rotated.ok, true);
    if (!rotated.ok) return;
    assert.notEqual(rotated.rawToken, first.rawToken);

    // Replaying the revoked first token triggers reuse containment
    const replay = rotateRefreshSession(first.rawToken);
    assert.equal(replay.ok, false);
    if (!replay.ok) {
      assert.equal(replay.reason, 'reused');
    }

    // The newly rotated session must also now be revoked
    const afterReuse = rotateRefreshSession(rotated.rawToken);
    assert.equal(afterReuse.ok, false);
  });

  it('parses cookies and supports explicit revocation on logout', () => {
    const parsed = parseCookies('foo=bar; fp_refresh=fpr_abc%3D123; theme=light');
    assert.equal(parsed.fp_refresh, 'fpr_abc=123');

    const user = makeTestUser();
    db.state.users.push(user);
    const issued = issueRefreshSession(user);
    assert.equal(revokeRefreshSessionByToken(issued.rawToken), true);
    assert.equal(revokeRefreshSessionByToken(issued.rawToken), false);
  });
});

describe('Cron scheduler', () => {
  beforeEach(() => {
    db.resetForTests();
    scheduler.stopAllSchedules();
  });
  afterEach(() => scheduler.stopAllSchedules());

  it('validates cron syntax, hydrates active workflows, and removes paused/deleted schedules', () => {
    assert.equal(isValidCronExpression('0 9 * * 1-5'), true);
    assert.equal(isValidCronExpression('*/5 * * * *'), true);
    assert.equal(isValidCronExpression('invalid-cron'), false);

    const activeWf = makeSimpleWorkflow({
      status: 'active',
      scheduleCron: '0 8 * * *',
      scheduleEnabled: true,
    });
    const pausedWf = makeSimpleWorkflow({
      status: 'paused',
      scheduleCron: '0 9 * * *',
      scheduleEnabled: false,
    });
    db.state.workflows.push(activeWf, pausedWf);

    const count = scheduler.hydrateSchedulesFromStore();
    assert.equal(count, 1);
    assert.equal(scheduler.getActiveScheduleCount(), 1);

    scheduler.removeWorkflowSchedule(activeWf.id);
    assert.equal(scheduler.getActiveScheduleCount(), 0);
  });
});

describe('persistent execution queue', () => {
  it('persists execution data before adding the BullMQ job', async () => {
    const calls: string[] = [];
    await enqueueAfterPersistence(
      async () => { calls.push('persist'); },
      async () => { calls.push('enqueue'); }
    );
    assert.deepEqual(calls, ['persist', 'enqueue']);
  });
});

describe('SMTP mailer & retry tracking', () => {
  beforeEach(() => {
    db.resetForTests();
    setMailTransportForTests(null);
  });
  afterEach(() => setMailTransportForTests(null));

  it('schedules password reset delivery without waiting for SMTP', async () => {
    setMailTransportForTests({
      sendMail: () => new Promise((resolve) => {
        setTimeout(() => resolve({ messageId: '<reset-delayed@example>' }), 100);
      }),
    });

    const started = Date.now();
    schedulePasswordResetEmail({
      orgId: 'org_reset',
      to: 'browser.local@local.test',
      token: 'reset-token-test-123456',
      appUrl: 'http://localhost:3000',
    }, () => assert.fail('unexpected reset delivery error'));

    assert.ok(Date.now() - started < 50);
    await new Promise((resolve) => setTimeout(resolve, 120));
  });

  it('delivers password reset email text without exposing the token through an outbox result', async () => {
    let sentOptions: { to?: string; subject?: string; text?: string } | undefined;
    setMailTransportForTests({
      sendMail: async (options) => {
        sentOptions = options;
        return { messageId: '<reset-42@smtp.example>' };
      },
    });

    const token = 'reset-token-test-123456';
    const { entry, sent } = await deliverPasswordResetEmail({
      orgId: 'org_reset',
      to: 'browser.local@local.test',
      token,
      appUrl: 'http://localhost:3000',
    });

    assert.equal(sent, true);
    assert.equal(entry.deliveryStatus, 'sent');
    assert.equal(sentOptions?.to, 'browser.local@local.test');
    assert.equal(sentOptions?.subject, 'Reset your FlowPilot password');
    assert.match(sentOptions?.text || '', /reset-token-test-123456/);
  });

  it('records sandbox outbox entries when SMTP is unconfigured', async () => {
    const { entry, sent } = await deliverWorkflowEmail({
      orgId: 'org_1',
      workflowId: 'wf_1',
      executionId: 'exec_1',
      to: 'alerts@example.com',
      subject: 'Test Alert',
      body: 'Body content',
    });
    assert.equal(sent, true);
    assert.equal(entry.deliveryMode, 'sandbox_outbox');
    assert.equal(entry.deliveryStatus, 'sent');
    assert.equal(entry.attempts, 1);
  });

  it('retries transient SMTP failures and records messageId on success', async () => {
    let calls = 0;
    setMailTransportForTests({
      sendMail: async () => {
        calls += 1;
        if (calls === 1) throw new Error('451 Temporary relay failure');
        return { messageId: '<msg-42@smtp.example>' };
      },
    });

    const { entry, sent } = await deliverWorkflowEmail({
      orgId: 'org_1',
      workflowId: 'wf_1',
      executionId: 'exec_2',
      to: 'ops@example.com',
      subject: 'Retry Test',
      body: 'Hello',
      maxRetries: 2,
    });

    assert.equal(sent, true);
    assert.equal(entry.deliveryMode, 'smtp_live');
    assert.equal(entry.deliveryStatus, 'sent');
    assert.equal(entry.attempts, 2);
    assert.equal(entry.messageId, '<msg-42@smtp.example>');
  });

  it('marks delivery failed after exhausting retries and allows manual retry', async () => {
    let shouldFail = true;
    setMailTransportForTests({
      sendMail: async () => {
        if (shouldFail) throw new Error('550 Mailbox unavailable');
        return { messageId: '<recovered-99@smtp.example>' };
      },
    });

    await assert.rejects(
      () =>
        deliverWorkflowEmail({
          orgId: 'org_1',
          workflowId: 'wf_1',
          executionId: 'exec_3',
          to: 'fail@example.com',
          subject: 'Fail Test',
          body: 'Hello',
          maxRetries: 0,
        }),
      /SMTP email delivery failed/
    );

    const saved = db.state.outbox[0];
    assert.equal(saved.deliveryStatus, 'failed');
    assert.match(saved.lastError || '', /550 Mailbox unavailable/);

    shouldFail = false;
    const retried = await retryOutboxEmail(saved, 0);
    assert.equal(retried.sent, true);
    assert.equal(saved.deliveryStatus, 'sent');
    assert.equal(saved.messageId, '<recovered-99@smtp.example>');
  });
});

describe('Concurrent executions & simulated restart persistence', () => {
  it('executes multiple workflows concurrently without cross-contamination', async () => {
    db.resetForTests();
    const wf = makeSimpleWorkflow();
    db.state.workflows.push(wf);

    const runs = await Promise.all(
      Array.from({ length: 6 }, (_, i) => {
        const exec = createExecutionRecord(wf, 'manual', { id: `ORD-${i}` }, 'Test');
        return runWorkflowExecution(exec, wf);
      })
    );

    assert.equal(runs.length, 6);
    for (let i = 0; i < 6; i++) {
      assert.equal(runs[i].status, 'completed');
      const transformTrace = runs[i].nodeTraces.find((t) => t.nodeId === 'n_transform');
      assert.deepEqual(transformTrace?.output, { id: `ORD-${i}`, ok: 'yes' });
    }
  });

  it('persists workflows, users, and executions across simulated server restart', () => {
    const tempPath = makeTempStorePath();
    db.setPathForTests(tempPath);
    try {
      db.resetForTests();
      const user = makeTestUser('org_persist');
      const wf = makeSimpleWorkflow({ orgId: 'org_persist', name: 'Restart Surviver' });
      db.state.users.push(user);
      db.state.workflows.push(wf);
      db.flushSync();

      // Simulate restart by wiping memory state and reloading from disk
      db.resetForTests();
      assert.equal(db.state.workflows.length, 0);

      db.reloadFromDisk();
      assert.equal(db.state.workflows.length, 1);
      assert.equal(db.state.workflows[0].name, 'Restart Surviver');
      assert.equal(db.state.users.length, 1);
      assert.equal(db.state.users[0].email, 'op@flowpilot.test');
    } finally {
      db.setPathForTests(null);
      fs.rmSync(path.dirname(tempPath), { recursive: true, force: true });
    }
  });
});
