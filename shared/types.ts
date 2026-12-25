export type UserRole = 'admin' | 'editor' | 'viewer';

export interface Organization {
  id: string;
  name: string;
  slug: string;
  plan: 'Starter' | 'Pro' | 'Enterprise';
  isDemo?: boolean;
  createdAt: string;
}

export interface UserRecord {
  id: string;
  orgId: string;
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
  avatarUrl?: string;
  jobTitle?: string;
  preferences: {
    emailOnFailure: boolean;
    compactTables: boolean;
    timezone: string;
  };
  createdAt: string;
}

export type PublicUser = Omit<UserRecord, 'passwordHash'>;

export interface PasswordResetToken {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  used: boolean;
  createdAt: string;
}

export interface RefreshSessionRecord {
  id: string;
  userId: string;
  orgId: string;
  tokenHash: string;
  expiresAt: string;
  revokedAt?: string;
  createdAt: string;
}

export type NodeCategory = 'trigger' | 'logic' | 'action' | 'ai';

export type NodeType =
  | 'webhook'
  | 'schedule'
  | 'event'
  | 'condition'
  | 'branch'
  | 'delay'
  | 'http_request'
  | 'transform'
  | 'email'
  | 'database'
  | 'ai_transform';

export interface NodePosition {
  x: number;
  y: number;
}

export interface NodeRetryPolicy {
  maxRetries: number;
  backoffMs: number;
}

export interface WorkflowNode {
  id: string;
  type: NodeType;
  category: NodeCategory;
  label: string;
  description?: string;
  position: NodePosition;
  config: Record<string, unknown>;
  retryPolicy: NodeRetryPolicy;
  timeoutMs: number;
  onError: 'stop' | 'continue' | 'error_branch';
}

export type EdgeHandle = 'default' | 'true' | 'false' | 'error' | 'case_a' | 'case_b';

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: EdgeHandle;
  label?: string;
}

export type WorkflowStatus = 'draft' | 'active' | 'paused' | 'archived';

export interface Workflow {
  id: string;
  orgId: string;
  name: string;
  description: string;
  status: WorkflowStatus;
  version: number;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
  webhookKey: string;
  scheduleCron?: string;
  scheduleEnabled?: boolean;
  eventTopic?: string;
  tags: string[];
  lastRunAt?: string;
  lastRunStatus?: ExecutionStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface ValidationIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface GraphValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
  executionOrder: string[];
}

export type ExecutionStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'timed_out';
export type NodeExecutionStatus = 'pending' | 'running' | 'completed' | 'failed' | 'skipped' | 'retrying';

export interface NodeExecutionTrace {
  nodeId: string;
  nodeLabel: string;
  nodeType: NodeType;
  status: NodeExecutionStatus;
  attempt: number;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  error?: string;
}

export interface ExecutionLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'debug';
  nodeId?: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface WorkflowExecution {
  id: string;
  orgId: string;
  workflowId: string;
  workflowName: string;
  workflowVersion: number;
  triggerType: 'manual' | 'webhook' | 'schedule' | 'event' | 'retry';
  triggeredBy?: string;
  status: ExecutionStatus;
  inputPayload: Record<string, unknown>;
  nodeTraces: NodeExecutionTrace[];
  logs: ExecutionLogEntry[];
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  errorMessage?: string;
  stepCount: number;
  maxSteps: number;
}

export type IntegrationProvider = 'slack' | 'smtp' | 'http_api' | 'database' | 'webhook_signing' | 'custom';

export interface IntegrationRecord {
  id: string;
  orgId: string;
  name: string;
  provider: IntegrationProvider;
  description: string;
  status: 'connected' | 'unconfigured' | 'error';
  encryptedConfig: string;
  configSummary: Record<string, string>;
  lastTestedAt?: string;
  lastTestResult?: 'ok' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export type PublicIntegration = Omit<IntegrationRecord, 'encryptedConfig'>;

export interface ApiKeyRecord {
  id: string;
  orgId: string;
  name: string;
  prefix: string;
  keyHash: string;
  role: UserRole;
  createdBy: string;
  lastUsedAt?: string;
  revokedAt?: string;
  createdAt: string;
}

export type PublicApiKey = Omit<ApiKeyRecord, 'keyHash'>;

export interface OrgDataDocument {
  id: string;
  orgId: string;
  collection: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface EmailOutboxEntry {
  id: string;
  orgId: string;
  workflowId: string;
  executionId: string;
  to: string;
  subject: string;
  body: string;
  deliveryMode: 'smtp_live' | 'sandbox_outbox';
  deliveryStatus: 'queued' | 'sent' | 'failed';
  attempts: number;
  messageId?: string;
  lastError?: string;
  sentAt: string;
}

export interface ActivityEvent {
  id: string;
  orgId: string;
  actor: string;
  action: string;
  target: string;
  kind: 'workflow' | 'execution' | 'integration' | 'auth' | 'settings';
  createdAt: string;
}

export interface AiDraftWorkflow {
  name: string;
  description: string;
  summary: string;
  nodes: Array<
    WorkflowNode & {
      explanation: string;
    }
  >;
  edges: WorkflowEdge[];
  notes: string[];
}

export interface DashboardMetrics {
  totalWorkflows: number;
  activeWorkflows: number;
  totalExecutions: number;
  successRate: number;
  failedExecutions: number;
  runningExecutions: number;
  avgDurationMs: number;
  timeseries: Array<{
    date: string;
    completed: number;
    failed: number;
    avgDurationMs: number;
  }>;
  recentExecutions: WorkflowExecution[];
  activityFeed: ActivityEvent[];
  topErrors: Array<{
    message: string;
    count: number;
    workflowName: string;
    lastOccurredAt: string;
  }>;
  nodePerformance: Array<{
    nodeType: NodeType;
    avgDurationMs: number;
    runs: number;
    failureRate: number;
  }>;
}

export type WsServerEvent =
  | { type: 'auth:ok'; userId: string; orgId: string }
  | { type: 'auth:error'; message: string }
  | { type: 'execution:started'; execution: WorkflowExecution }
  | { type: 'execution:node_updated'; executionId: string; workflowId: string; trace: NodeExecutionTrace }
  | { type: 'execution:log'; executionId: string; workflowId: string; entry: ExecutionLogEntry }
  | { type: 'execution:completed'; execution: WorkflowExecution }
  | { type: 'workflow:updated'; workflow: Workflow }
  | { type: 'activity:created'; activity: ActivityEvent };

export interface NodeCatalogItem {
  type: NodeType;
  category: NodeCategory;
  name: string;
  summary: string;
  defaultConfig: Record<string, unknown>;
  defaultTimeoutMs: number;
  outputs: EdgeHandle[];
}

export const NODE_CATALOG: NodeCatalogItem[] = [
  {
    type: 'webhook',
    category: 'trigger',
    name: 'Webhook Trigger',
    summary: 'Start workflow when an HTTP POST hits a unique endpoint.',
    defaultConfig: { method: 'POST', requireSignature: false },
    defaultTimeoutMs: 5000,
    outputs: ['default'],
  },
  {
    type: 'schedule',
    category: 'trigger',
    name: 'Schedule Trigger',
    summary: 'Run on a recurring interval or cron expression.',
    defaultConfig: { cron: '0 9 * * *', timezone: 'UTC' },
    defaultTimeoutMs: 5000,
    outputs: ['default'],
  },
  {
    type: 'event',
    category: 'trigger',
    name: 'Event Trigger',
    summary: 'Listen to internal events like order.created or lead.captured.',
    defaultConfig: { topic: 'order.created' },
    defaultTimeoutMs: 5000,
    outputs: ['default'],
  },
  {
    type: 'condition',
    category: 'logic',
    name: 'Condition',
    summary: 'Route execution down True or False branch from an expression.',
    defaultConfig: { expression: 'trigger.amount >= 500' },
    defaultTimeoutMs: 3000,
    outputs: ['true', 'false'],
  },
  {
    type: 'branch',
    category: 'logic',
    name: 'Switch Branch',
    summary: 'Split flow into Case A or Case B by matching a field value.',
    defaultConfig: { field: 'trigger.priority', caseAValue: 'high', caseBValue: 'normal' },
    defaultTimeoutMs: 3000,
    outputs: ['case_a', 'case_b'],
  },
  {
    type: 'delay',
    category: 'logic',
    name: 'Delay',
    summary: 'Pause execution briefly before invoking downstream actions.',
    defaultConfig: { durationMs: 400 },
    defaultTimeoutMs: 10000,
    outputs: ['default'],
  },
  {
    type: 'http_request',
    category: 'action',
    name: 'HTTP Request',
    summary: 'Send outbound GET/POST/PUT requests with retry support.',
    defaultConfig: {
      method: 'POST',
      url: 'https://httpbin.org/post',
      headers: { 'Content-Type': 'application/json' },
      bodyTemplate: '{"event":"{{trigger.event}}"}',
      testMode: true,
    },
    defaultTimeoutMs: 8000,
    outputs: ['default', 'error'],
  },
  {
    type: 'transform',
    category: 'action',
    name: 'Data Transform',
    summary: 'Map, reshape, and interpolate fields into a clean JSON object.',
    defaultConfig: {
      mapping: {
        summary: 'Processed {{trigger.id}}',
        total: '{{trigger.amount}}',
        source: 'flowpilot',
      },
    },
    defaultTimeoutMs: 3000,
    outputs: ['default'],
  },
  {
    type: 'email',
    category: 'action',
    name: 'Send Email',
    summary: 'Compose and dispatch notification emails (live SMTP or outbox).',
    defaultConfig: {
      to: 'ops@acme.io',
      subject: 'Workflow Alert: {{trigger.id}}',
      body: 'An event matched your automation criteria.',
    },
    defaultTimeoutMs: 8000,
    outputs: ['default', 'error'],
  },
  {
    type: 'database',
    category: 'action',
    name: 'Database Operation',
    summary: 'Insert, query, or update records in your workspace collections.',
    defaultConfig: {
      operation: 'insert',
      collection: 'automation_records',
      documentTemplate: {
        reference: '{{trigger.id}}',
        status: 'recorded',
      },
    },
    defaultTimeoutMs: 5000,
    outputs: ['default', 'error'],
  },
  {
    type: 'ai_transform',
    category: 'ai',
    name: 'Gemini Summarize',
    summary: 'Classify, enrich, or summarize payload text using Gemini.',
    defaultConfig: {
      instruction: 'Summarize the incoming payload in one crisp sentence and assign urgency (low, medium, high).',
      inputField: 'trigger',
    },
    defaultTimeoutMs: 15000,
    outputs: ['default', 'error'],
  },
];
