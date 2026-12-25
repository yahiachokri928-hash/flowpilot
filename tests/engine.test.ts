import assert from 'node:assert/strict';
import test from 'node:test';
import type { Workflow, WorkflowNode } from '../shared/types.ts';
import {
  decryptSecretObject,
  encryptSecretObject,
  hashPassword,
  signJwt,
  verifyJwt,
  verifyPassword,
} from '../server/crypto.ts';
import {
  createExecutionRecord,
  evaluateCondition,
  interpolateString,
  runWorkflowExecution,
  validateWorkflowGraph,
} from '../server/engine.ts';
import { validateOutboundUrl } from '../server/ssrf.ts';
import { db } from '../server/storage.ts';

function makeNode(partial: Partial<WorkflowNode> & Pick<WorkflowNode, 'id' | 'type' | 'category' | 'label'>): WorkflowNode {
  return {
    position: { x: 0, y: 0 },
    config: {},
    retryPolicy: { maxRetries: 0, backoffMs: 100 },
    timeoutMs: 3000,
    onError: 'stop',
    ...partial,
  };
}

test('crypto: scrypt password hashing and verification', () => {
  const hash = hashPassword('StrongPass!2026');
  assert.ok(hash.includes(':'));
  assert.equal(verifyPassword('StrongPass!2026', hash), true);
  assert.equal(verifyPassword('WrongPassword', hash), false);
});

test('crypto: JWT sign and verify enforces signature integrity', () => {
  const token = signJwt({ sub: 'usr_1', orgId: 'org_1', email: 'a@b.com', role: 'admin' }, 60);
  const claims = verifyJwt(token);
  assert.ok(claims);
  assert.equal(claims?.sub, 'usr_1');
  assert.equal(claims?.role, 'admin');
  assert.equal(verifyJwt(`${token}tampered`), null);
});

test('crypto: AES-256-GCM integration credential encryption roundtrip', () => {
  const raw = { apiToken: 'sk_live_secret_value', host: 'smtp.example.com' };
  const enc = encryptSecretObject(raw);
  assert.ok(!enc.includes('sk_live_secret_value'));
  const dec = decryptSecretObject(enc);
  assert.deepEqual(dec, raw);
});

test('ssrf: blocks loopback, private, and cloud metadata addresses', () => {
  assert.equal(validateOutboundUrl('http://127.0.0.1:8080/admin').ok, false);
  assert.equal(validateOutboundUrl('http://localhost:3000/api').ok, false);
  assert.equal(validateOutboundUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateOutboundUrl('http://10.0.0.15/internal').ok, false);
  assert.equal(validateOutboundUrl('ftp://example.com/file').ok, false);
  assert.equal(validateOutboundUrl('https://httpbin.org/post').ok, true);
});

test('engine: safe condition evaluator supports comparisons, contains, exists, and logical ops', () => {
  const ctx = {
    trigger: {
      amount: 1200,
      segment: 'enterprise',
      note: 'Urgent billing escalation',
      flag: true,
    },
  };
  assert.equal(evaluateCondition('trigger.amount >= 500', ctx), true);
  assert.equal(evaluateCondition('trigger.amount < 500', ctx), false);
  assert.equal(evaluateCondition("trigger.segment == 'enterprise' && trigger.amount > 1000", ctx), true);
  assert.equal(evaluateCondition("trigger.note contains 'urgent'", ctx), true);
  assert.equal(evaluateCondition('trigger.email exists', ctx), false);
  assert.equal(evaluateCondition('trigger.flag', ctx), true);
});

test('engine: interpolateString replaces dot-paths safely and blocks prototype traversal', () => {
  const ctx = {
    trigger: { id: 'ORD-42', customer: { name: 'Acme' } },
  };
  assert.equal(interpolateString('Order {{trigger.id}} for {{trigger.customer.name}}', ctx), 'Order ORD-42 for Acme');
  assert.equal(interpolateString('{{trigger.__proto__.polluted}}', ctx), '');
});

test('engine: graph validator detects missing trigger, dangling edges, and cycles', () => {
  const noTrigger = validateWorkflowGraph(
    [makeNode({ id: 'a', type: 'transform', category: 'action', label: 'Transform' })],
    []
  );
  assert.equal(noTrigger.valid, false);
  assert.ok(noTrigger.issues.some((i) => i.code === 'NO_TRIGGER'));

  const cyclic = validateWorkflowGraph(
    [
      makeNode({ id: 't', type: 'webhook', category: 'trigger', label: 'Trigger' }),
      makeNode({ id: 'a', type: 'transform', category: 'action', label: 'A' }),
      makeNode({ id: 'b', type: 'transform', category: 'action', label: 'B' }),
    ],
    [
      { id: 'e1', source: 't', target: 'a', sourceHandle: 'default' },
      { id: 'e2', source: 'a', target: 'b', sourceHandle: 'default' },
      { id: 'e3', source: 'b', target: 'a', sourceHandle: 'default' },
    ]
  );
  assert.equal(cyclic.valid, false);
  assert.ok(cyclic.issues.some((i) => i.code === 'CYCLE_DETECTED'));
});

test('engine: end-to-end execution follows conditional true branch and persists DB & email actions', async () => {
  db.resetForTests();

  const wf: Workflow = {
    id: 'wf_test_1',
    orgId: 'org_test_1',
    name: 'Order Branch Test',
    description: 'Verifies conditional routing',
    status: 'active',
    version: 1,
    webhookKey: 'key123',
    tags: [],
    createdBy: 'usr_1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    nodes: [
      makeNode({ id: 't1', type: 'webhook', category: 'trigger', label: 'Webhook' }),
      makeNode({
        id: 'c1',
        type: 'condition',
        category: 'logic',
        label: 'High Value?',
        config: { expression: 'trigger.amount >= 500' },
      }),
      makeNode({
        id: 'd1',
        type: 'database',
        category: 'action',
        label: 'Save High',
        config: {
          operation: 'insert',
          collection: 'test_orders',
          documentTemplate: { id: '{{trigger.id}}', tier: 'vip' },
        },
      }),
      makeNode({
        id: 'e1',
        type: 'email',
        category: 'action',
        label: 'Skip Low',
        config: { to: 'low@example.com', subject: 'Low', body: 'Low order' },
      }),
    ],
    edges: [
      { id: 'ed1', source: 't1', target: 'c1', sourceHandle: 'default' },
      { id: 'ed2', source: 'c1', target: 'd1', sourceHandle: 'true' },
      { id: 'ed3', source: 'c1', target: 'e1', sourceHandle: 'false' },
    ],
  };

  const exec = createExecutionRecord(wf, 'manual', { id: 'ORD-77', amount: 750 }, 'Tester');
  const result = await runWorkflowExecution(exec, wf);

  assert.equal(result.status, 'completed');
  assert.equal(result.nodeTraces.find((t) => t.nodeId === 'd1')?.status, 'completed');
  assert.equal(result.nodeTraces.find((t) => t.nodeId === 'e1')?.status, 'skipped');
  assert.equal(db.state.documents.length, 1);
  assert.equal(db.state.documents[0].data.tier, 'vip');
  assert.equal(db.state.outbox.length, 0);
});
