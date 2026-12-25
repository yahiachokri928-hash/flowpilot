import type {
  EdgeHandle,
  ExecutionLogEntry,
  GraphValidationResult,
  NodeExecutionTrace,
  ValidationIssue,
  Workflow,
  WorkflowEdge,
  WorkflowExecution,
  WorkflowNode,
} from '../shared/types.ts';
import { runAiTransformNode } from './ai.ts';
import { randomId } from './crypto.ts';
import { logger } from './logger.ts';
import { deliverWorkflowEmail } from './mailer.ts';
import { validateOutboundUrlWithDns } from './ssrf.ts';
import { db } from './storage.ts';
import { wsHub } from './ws.ts';

const MAX_NODES_PER_WORKFLOW = 50;
const MAX_EXECUTION_STEPS = 100;
const MAX_EXECUTION_DURATION_MS = 60_000;

export function getByPath(root: Record<string, unknown>, pathExpr: string): unknown {
  const parts = pathExpr
    .trim()
    .split('.')
    .filter(Boolean);
  let cur: unknown = root;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
    if (part === '__proto__' || part === 'constructor' || part === 'prototype') return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

export function interpolateString(template: string, context: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_match, expr: string) => {
    const value = getByPath(context, expr);
    if (value === undefined || value === null) return '';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  });
}

export function interpolateDeep(value: unknown, context: Record<string, unknown>): unknown {
  if (typeof value === 'string') return interpolateString(value, context);
  if (Array.isArray(value)) return value.map((item) => interpolateDeep(item, context));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      out[k] = interpolateDeep(v, context);
    }
    return out;
  }
  return value;
}

function parseLiteralOrPath(token: string, context: Record<string, unknown>): unknown {
  const trimmed = token.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
  return getByPath(context, trimmed);
}

function evaluateSingleClause(clause: string, context: Record<string, unknown>): boolean {
  const trimmed = clause.trim();
  if (!trimmed) return false;

  const existsMatch = trimmed.match(/^([a-zA-Z0-9_.-]+)\s+exists$/i);
  if (existsMatch) {
    const v = getByPath(context, existsMatch[1]);
    return v !== undefined && v !== null && v !== '';
  }

  const containsMatch = trimmed.match(/^(.+?)\s+contains\s+(.+)$/i);
  if (containsMatch) {
    const left = parseLiteralOrPath(containsMatch[1], context);
    const right = parseLiteralOrPath(containsMatch[2], context);
    if (typeof left === 'string') return left.toLowerCase().includes(String(right ?? '').toLowerCase());
    if (Array.isArray(left)) return left.includes(right);
    return false;
  }

  const opMatch = trimmed.match(/^(.+?)\s*(===|!==|==|!=|>=|<=|>|<)\s*(.+)$/);
  if (opMatch) {
    const left = parseLiteralOrPath(opMatch[1], context);
    const op = opMatch[2];
    const right = parseLiteralOrPath(opMatch[3], context);
    const numLeft = typeof left === 'number' ? left : Number(left);
    const numRight = typeof right === 'number' ? right : Number(right);
    const bothNumeric = left !== '' && right !== '' && !Number.isNaN(numLeft) && !Number.isNaN(numRight);

    switch (op) {
      case '==':
      case '===':
        return bothNumeric ? numLeft === numRight : String(left ?? '') === String(right ?? '');
      case '!=':
      case '!==':
        return bothNumeric ? numLeft !== numRight : String(left ?? '') !== String(right ?? '');
      case '>=':
        return bothNumeric && numLeft >= numRight;
      case '<=':
        return bothNumeric && numLeft <= numRight;
      case '>':
        return bothNumeric && numLeft > numRight;
      case '<':
        return bothNumeric && numLeft < numRight;
      default:
        return false;
    }
  }

  const truthyVal = parseLiteralOrPath(trimmed, context);
  return Boolean(truthyVal);
}

export function evaluateCondition(expression: string, context: Record<string, unknown>): boolean {
  const orGroups = expression.split(/\s*\|\|\s*|\s+or\s+/i);
  return orGroups.some((orPart) => {
    const andClauses = orPart.split(/\s*&&\s*|\s+and\s+/i);
    return andClauses.every((clause) => evaluateSingleClause(clause, context));
  });
}

export function validateWorkflowGraph(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[]
): GraphValidationResult {
  const issues: ValidationIssue[] = [];
  const nodeMap = new Map<string, WorkflowNode>();

  if (nodes.length === 0) {
    issues.push({
      severity: 'error',
      code: 'EMPTY_GRAPH',
      message: 'Add at least one trigger node and one action node.',
    });
    return { valid: false, issues, executionOrder: [] };
  }

  if (nodes.length > MAX_NODES_PER_WORKFLOW) {
    issues.push({
      severity: 'error',
      code: 'TOO_MANY_NODES',
      message: `Workflow exceeds the maximum limit of ${MAX_NODES_PER_WORKFLOW} nodes.`,
    });
  }

  for (const node of nodes) {
    if (nodeMap.has(node.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_NODE_ID',
        message: `Duplicate node ID detected: ${node.id}.`,
        nodeId: node.id,
      });
    } else {
      nodeMap.set(node.id, node);
    }

    if (!node.label || !node.label.trim()) {
      issues.push({
        severity: 'warning',
        code: 'MISSING_LABEL',
        message: `Node ${node.id} is missing a label.`,
        nodeId: node.id,
      });
    }

    if (node.type === 'http_request') {
      const url = String(node.config.url || '').trim();
      if (!url) {
        issues.push({
          severity: 'error',
          code: 'MISSING_URL',
          message: `"${node.label}" requires an HTTP URL.`,
          nodeId: node.id,
        });
      }
    }
    if (node.type === 'email') {
      const to = String(node.config.to || '').trim();
      if (!to) {
        issues.push({
          severity: 'error',
          code: 'MISSING_EMAIL_TO',
          message: `"${node.label}" requires a recipient email address.`,
          nodeId: node.id,
        });
      }
    }
    if (node.type === 'condition') {
      const expr = String(node.config.expression || '').trim();
      if (!expr) {
        issues.push({
          severity: 'error',
          code: 'MISSING_EXPRESSION',
          message: `"${node.label}" requires a condition expression.`,
          nodeId: node.id,
        });
      }
    }
    if (node.type === 'database') {
      const col = String(node.config.collection || '').trim();
      if (!col) {
        issues.push({
          severity: 'error',
          code: 'MISSING_COLLECTION',
          message: `"${node.label}" requires a target collection name.`,
          nodeId: node.id,
        });
      }
    }
  }

  const triggers = nodes.filter((n) => n.category === 'trigger');
  if (triggers.length === 0) {
    issues.push({
      severity: 'error',
      code: 'NO_TRIGGER',
      message: 'Every workflow must include at least one trigger node.',
    });
  } else if (triggers.length > 1) {
    issues.push({
      severity: 'warning',
      code: 'MULTIPLE_TRIGGERS',
      message: 'Multiple trigger nodes found; the first trigger will start manual and API runs.',
    });
  }

  // Validate edges & compute in-degree for topological sort (cycle detection)
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const node of nodes) {
    adjacency.set(node.id, []);
    inDegree.set(node.id, 0);
  }

  for (const edge of edges) {
    if (!nodeMap.has(edge.source) || !nodeMap.has(edge.target)) {
      issues.push({
        severity: 'error',
        code: 'DANGLING_EDGE',
        message: 'A connection references a node that no longer exists.',
        edgeId: edge.id,
      });
      continue;
    }
    if (edge.source === edge.target) {
      issues.push({
        severity: 'error',
        code: 'SELF_LOOP',
        message: `"${nodeMap.get(edge.source)?.label}" cannot connect to itself.`,
        nodeId: edge.source,
        edgeId: edge.id,
      });
      continue;
    }
    adjacency.get(edge.source)!.push(edge.target);
    inDegree.set(edge.target, (inDegree.get(edge.target) || 0) + 1);
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(id);
  }

  const executionOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    executionOrder.push(current);
    for (const next of adjacency.get(current) || []) {
      const nextDeg = (inDegree.get(next) || 0) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  if (executionOrder.length < nodeMap.size) {
    issues.push({
      severity: 'error',
      code: 'CYCLE_DETECTED',
      message: 'Cycle detected in workflow graph. Remove circular connections to prevent infinite loops.',
    });
  }

  // Reachability check from primary trigger
  if (triggers.length > 0) {
    const reachable = new Set<string>();
    const stack = [triggers[0].id];
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (reachable.has(id)) continue;
      reachable.add(id);
      for (const nxt of adjacency.get(id) || []) stack.push(nxt);
    }
    for (const node of nodes) {
      if (!reachable.has(node.id) && node.category !== 'trigger') {
        issues.push({
          severity: 'warning',
          code: 'UNREACHABLE_NODE',
          message: `"${node.label}" is not reachable from the trigger node.`,
          nodeId: node.id,
        });
      }
    }
  }

  const hasErrors = issues.some((i) => i.severity === 'error');
  return { valid: !hasErrors, issues, executionOrder };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Node "${label}" timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise
      .then((val) => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runSingleNode(
  node: WorkflowNode,
  workflow: Workflow,
  execution: WorkflowExecution,
  context: Record<string, unknown>
): Promise<{ output: unknown; branchHandle: EdgeHandle }> {
  switch (node.type) {
    case 'webhook':
    case 'schedule':
    case 'event': {
      return {
        output: context.trigger,
        branchHandle: 'default',
      };
    }

    case 'condition': {
      const expr = String(node.config.expression || '').trim();
      const matched = evaluateCondition(expr, context);
      return {
        output: { expression: expr, matched, branch: matched ? 'true' : 'false' },
        branchHandle: matched ? 'true' : 'false',
      };
    }

    case 'branch': {
      const field = String(node.config.field || 'trigger.priority');
      const caseA = String(node.config.caseAValue ?? 'high');
      const caseB = String(node.config.caseBValue ?? 'normal');
      const actual = String(getByPath(context, field) ?? '');
      const handle: EdgeHandle = actual.toLowerCase() === caseA.toLowerCase() ? 'case_a' : 'case_b';
      return {
        output: { field, actual, expectedA: caseA, expectedB: caseB, selected: handle },
        branchHandle: handle,
      };
    }

    case 'delay': {
      const requested = Number(node.config.durationMs ?? 300);
      const bounded = Math.max(50, Math.min(5000, Number.isFinite(requested) ? requested : 300));
      await sleep(bounded);
      return { output: { delayedMs: bounded }, branchHandle: 'default' };
    }

    case 'transform': {
      const mapping = node.config.mapping && typeof node.config.mapping === 'object'
        ? node.config.mapping
        : { raw: context.trigger };
      const transformed = interpolateDeep(mapping, context);
      return { output: transformed, branchHandle: 'default' };
    }

    case 'http_request': {
      const rawUrl = interpolateString(String(node.config.url || ''), context).trim();
      const method = String(node.config.method || 'POST').toUpperCase();
      const testMode = node.config.testMode !== false;

      const check = await validateOutboundUrlWithDns(rawUrl);
      if (!check.ok) {
        throw new Error(`HTTP request blocked: ${check.reason}`);
      }

      const rawBody = node.config.bodyTemplate
        ? interpolateString(String(node.config.bodyTemplate), context)
        : '';

      if (testMode) {
        await sleep(160);
        return {
          output: {
            mode: 'test_mode',
            method,
            url: check.url.toString(),
            status: 200,
            requestBodyPreview: rawBody.slice(0, 500),
            note: 'Simulated HTTP 200 response (disable Test Mode in Inspector to send live request).',
          },
          branchHandle: 'default',
        };
      }

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (node.config.headers && typeof node.config.headers === 'object') {
        for (const [k, v] of Object.entries(node.config.headers as Record<string, unknown>)) {
          if (k.toLowerCase() === 'host' || k.toLowerCase() === 'content-length') continue;
          headers[k] = interpolateString(String(v), context);
        }
      }

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(node.timeoutMs, 10_000));
      try {
        const res = await fetch(check.url.toString(), {
          method,
          headers,
          body: method === 'GET' || method === 'HEAD' ? undefined : rawBody || undefined,
          signal: controller.signal,
          redirect: 'manual',
        });
        const text = await res.text();
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} ${res.statusText}`);
        }
        let parsedBody: unknown = text.slice(0, 2000);
        try {
          parsedBody = JSON.parse(text);
        } catch {
          // keep text preview
        }
        return {
          output: { mode: 'live', method, url: check.url.toString(), status: res.status, body: parsedBody },
          branchHandle: 'default',
        };
      } finally {
        clearTimeout(timer);
      }
    }

    case 'email': {
      const to = interpolateString(String(node.config.to || ''), context).trim();
      const subject = interpolateString(String(node.config.subject || 'FlowPilot Notification'), context);
      const body = interpolateString(String(node.config.body || ''), context);
      if (!to) throw new Error('Email node requires a recipient address.');

      const { entry } = await deliverWorkflowEmail({
        orgId: workflow.orgId,
        workflowId: workflow.id,
        executionId: execution.id,
        to,
        subject,
        body,
        maxRetries: node.retryPolicy?.maxRetries ?? 2,
      });

      return {
        output: {
          sent: entry.deliveryStatus === 'sent',
          deliveryMode: entry.deliveryMode,
          deliveryStatus: entry.deliveryStatus,
          attempts: entry.attempts,
          messageId: entry.messageId,
          to,
          subject,
          outboxId: entry.id,
        },
        branchHandle: 'default',
      };
    }

    case 'database': {
      const operation = String(node.config.operation || 'insert');
      const collection = String(node.config.collection || 'automation_records')
        .toLowerCase()
        .replace(/[^a-z0-9_-]/g, '_');

      if (operation === 'query') {
        const docs = db.state.documents
          .filter((d) => d.orgId === workflow.orgId && d.collection === collection)
          .slice(0, 25);
        return {
          output: { operation, collection, count: docs.length, records: docs },
          branchHandle: 'default',
        };
      }

      if (operation === 'delete') {
        const targetId = interpolateString(String(node.config.targetId || ''), context);
        const before = db.state.documents.length;
        db.state.documents = db.state.documents.filter(
          (d) => !(d.orgId === workflow.orgId && d.collection === collection && d.id === targetId)
        );
        const deleted = before !== db.state.documents.length;
        db.save();
        return { output: { operation, collection, targetId, deleted }, branchHandle: 'default' };
      }

      const rawDoc = node.config.documentTemplate && typeof node.config.documentTemplate === 'object'
        ? node.config.documentTemplate
        : { payload: context.trigger };
      const docData = interpolateDeep(rawDoc, context) as Record<string, unknown>;
      const now = new Date().toISOString();
      const record = {
        id: randomId('doc'),
        orgId: workflow.orgId,
        collection,
        data: docData,
        createdAt: now,
        updatedAt: now,
      };
      db.state.documents.unshift(record);
      db.save();
      return {
        output: { operation: 'insert', collection, id: record.id, data: docData },
        branchHandle: 'default',
      };
    }

    case 'ai_transform': {
      const instruction = String(node.config.instruction || 'Summarize this payload clearly.');
      const field = String(node.config.inputField || 'trigger');
      const targetData = field === 'trigger' ? context.trigger : getByPath(context, field) ?? context.trigger;
      const result = await runAiTransformNode(instruction, targetData);
      return { output: result, branchHandle: 'default' };
    }

    default:
      throw new Error(`Unsupported node type: ${(node as WorkflowNode).type}`);
  }
}

export async function runWorkflowExecution(execution: WorkflowExecution, workflow: Workflow): Promise<WorkflowExecution> {
  const startedMs = Date.now();
  const validation = validateWorkflowGraph(workflow.nodes, workflow.edges);

  const pushLog = (level: ExecutionLogEntry['level'], message: string, nodeId?: string, meta?: Record<string, unknown>) => {
    const entry: ExecutionLogEntry = {
      id: randomId('log'),
      timestamp: new Date().toISOString(),
      level,
      nodeId,
      message,
      meta,
    };
    execution.logs.push(entry);
    wsHub.broadcastToOrg(execution.orgId, {
      type: 'execution:log',
      executionId: execution.id,
      workflowId: workflow.id,
      entry,
    });
  };

  execution.status = 'running';
  db.save();
  wsHub.broadcastToOrg(execution.orgId, { type: 'execution:started', execution });
  pushLog('info', `Started workflow "${workflow.name}" (v${workflow.version}) via ${execution.triggerType}`);

  if (!validation.valid) {
    const errSummary = validation.issues
      .filter((i) => i.severity === 'error')
      .map((i) => i.message)
      .join('; ');
    execution.status = 'failed';
    execution.errorMessage = `Validation failed: ${errSummary}`;
    execution.finishedAt = new Date().toISOString();
    execution.durationMs = Date.now() - startedMs;
    pushLog('error', execution.errorMessage);
    finalizeWorkflowRun(execution, workflow);
    return execution;
  }

  const nodeMap = new Map(workflow.nodes.map((n) => [n.id, n]));
  const traceMap = new Map<string, NodeExecutionTrace>();
  for (const node of workflow.nodes) {
    const trace: NodeExecutionTrace = {
      nodeId: node.id,
      nodeLabel: node.label,
      nodeType: node.type,
      status: 'pending',
      attempt: 0,
    };
    traceMap.set(node.id, trace);
    execution.nodeTraces.push(trace);
  }

  const context: Record<string, unknown> = {
    trigger: execution.inputPayload,
    steps: {} as Record<string, unknown>,
  };

  const triggerNode = workflow.nodes.find((n) => n.category === 'trigger')!;
  const queue: string[] = [triggerNode.id];
  const visited = new Set<string>();
  let fatalError: string | undefined;

  while (queue.length > 0) {
    if (Date.now() - startedMs > MAX_EXECUTION_DURATION_MS) {
      fatalError = `Execution timed out after ${MAX_EXECUTION_DURATION_MS}ms`;
      execution.status = 'timed_out';
      pushLog('error', fatalError);
      break;
    }

    if (execution.stepCount >= execution.maxSteps) {
      fatalError = `Execution exceeded maximum step limit (${execution.maxSteps})`;
      pushLog('error', fatalError);
      break;
    }

    const nodeId = queue.shift()!;
    if (visited.has(nodeId)) continue;
    visited.add(nodeId);

    const node = nodeMap.get(nodeId);
    if (!node) continue;

    const trace = traceMap.get(node.id)!;
    execution.stepCount += 1;
    trace.status = 'running';
    trace.startedAt = new Date().toISOString();
    trace.input = node.category === 'trigger' ? execution.inputPayload : { ...(context.steps as Record<string, unknown>) };
    wsHub.broadcastToOrg(execution.orgId, {
      type: 'execution:node_updated',
      executionId: execution.id,
      workflowId: workflow.id,
      trace: { ...trace },
    });

    const maxAttempts = Math.max(1, (node.retryPolicy?.maxRetries ?? 0) + 1);
    let succeeded = false;
    let output: unknown = undefined;
    let branchHandle: EdgeHandle = 'default';
    let lastError = '';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      trace.attempt = attempt;
      try {
        const timeoutMs = Math.max(500, Math.min(30_000, node.timeoutMs || 8000));
        const res = await withTimeout(runSingleNode(node, workflow, execution, context), timeoutMs, node.label);
        output = res.output;
        branchHandle = res.branchHandle;
        succeeded = true;
        break;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt < maxAttempts) {
          const backoff = Math.min(2000, (node.retryPolicy?.backoffMs || 300) * Math.pow(2, attempt - 1));
          trace.status = 'retrying';
          pushLog('warn', `Attempt ${attempt} failed (${lastError}); retrying in ${backoff}ms`, node.id);
          wsHub.broadcastToOrg(execution.orgId, {
            type: 'execution:node_updated',
            executionId: execution.id,
            workflowId: workflow.id,
            trace: { ...trace },
          });
          await sleep(backoff);
        }
      }
    }

    trace.finishedAt = new Date().toISOString();
    trace.durationMs = trace.startedAt
      ? new Date(trace.finishedAt).getTime() - new Date(trace.startedAt).getTime()
      : 0;

    if (succeeded) {
      trace.status = 'completed';
      trace.output = output;
      (context.steps as Record<string, unknown>)[node.id] = output;
      pushLog('info', `"${node.label}" completed (${trace.durationMs}ms)`, node.id);
      wsHub.broadcastToOrg(execution.orgId, {
        type: 'execution:node_updated',
        executionId: execution.id,
        workflowId: workflow.id,
        trace: { ...trace },
      });

      const outgoing = workflow.edges.filter(
        (e) => e.source === node.id && (e.sourceHandle === branchHandle || (branchHandle === 'default' && !e.sourceHandle))
      );
      for (const edge of outgoing) {
        if (!visited.has(edge.target)) queue.push(edge.target);
      }
    } else {
      trace.status = 'failed';
      trace.error = lastError;
      pushLog('error', `"${node.label}" failed: ${lastError}`, node.id);
      wsHub.broadcastToOrg(execution.orgId, {
        type: 'execution:node_updated',
        executionId: execution.id,
        workflowId: workflow.id,
        trace: { ...trace },
      });

      if (node.onError === 'error_branch') {
        const errEdges = workflow.edges.filter((e) => e.source === node.id && e.sourceHandle === 'error');
        if (errEdges.length > 0) {
          pushLog('warn', `Routing "${node.label}" failure to error branch`, node.id);
          for (const edge of errEdges) {
            if (!visited.has(edge.target)) queue.push(edge.target);
          }
          continue;
        }
      } else if (node.onError === 'continue') {
        pushLog('warn', `Continuing past failed node "${node.label}" (onError=continue)`, node.id);
        const contEdges = workflow.edges.filter((e) => e.source === node.id && e.sourceHandle === 'default');
        for (const edge of contEdges) {
          if (!visited.has(edge.target)) queue.push(edge.target);
        }
        continue;
      }

      fatalError = lastError;
      break;
    }
  }

  // Mark unvisited nodes as skipped
  for (const trace of execution.nodeTraces) {
    if (trace.status === 'pending') {
      trace.status = 'skipped';
    }
  }

  execution.finishedAt = new Date().toISOString();
  execution.durationMs = Date.now() - startedMs;
  if (execution.status !== 'timed_out') {
    execution.status = fatalError ? 'failed' : 'completed';
  }
  execution.errorMessage = fatalError;

  pushLog(
    execution.status === 'completed' ? 'info' : 'error',
    execution.status === 'completed'
      ? `Workflow completed in ${execution.durationMs}ms`
      : `Workflow finished with status "${execution.status}": ${fatalError || 'Unknown error'}`
  );

  finalizeWorkflowRun(execution, workflow);
  return execution;
}

function finalizeWorkflowRun(execution: WorkflowExecution, workflow: Workflow): void {
  const wf = db.state.workflows.find((w) => w.id === workflow.id);
  if (wf) {
    wf.lastRunAt = execution.startedAt;
    wf.lastRunStatus = execution.status;
  }

  const activity = {
    id: randomId('act'),
    orgId: execution.orgId,
    actor: execution.triggeredBy || 'System',
    action: execution.status === 'completed' ? 'Completed run for' : 'Failed run for',
    target: workflow.name,
    kind: 'execution' as const,
    createdAt: new Date().toISOString(),
  };
  db.state.activities.unshift(activity);
  db.trimExecutionsPerOrg(execution.orgId);
  db.trimActivitiesPerOrg(execution.orgId);
  db.save();

  wsHub.broadcastToOrg(execution.orgId, { type: 'execution:completed', execution });
  wsHub.broadcastToOrg(execution.orgId, { type: 'activity:created', activity });
  logger.info('Execution finalized', {
    executionId: execution.id,
    workflowId: workflow.id,
    status: execution.status,
    durationMs: execution.durationMs,
  });
}

export function createExecutionRecord(
  workflow: Workflow,
  triggerType: WorkflowExecution['triggerType'],
  inputPayload: Record<string, unknown>,
  triggeredBy?: string
): WorkflowExecution {
  const execution: WorkflowExecution = {
    id: randomId('exec'),
    orgId: workflow.orgId,
    workflowId: workflow.id,
    workflowName: workflow.name,
    workflowVersion: workflow.version,
    triggerType,
    triggeredBy,
    status: 'queued',
    inputPayload,
    nodeTraces: [],
    logs: [],
    startedAt: new Date().toISOString(),
    stepCount: 0,
    maxSteps: MAX_EXECUTION_STEPS,
  };
  db.state.executions.unshift(execution);
  db.save();
  return execution;
}
