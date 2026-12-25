import { GoogleGenAI } from '@google/genai';
import type { AiDraftWorkflow, NodeCategory, NodeType, WorkflowEdge } from '../shared/types.ts';
import { randomId } from './crypto.ts';

function getClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim()) {
    throw new Error('GEMINI_API_KEY is not configured in server environment secrets.');
  }
  return new GoogleGenAI({
    apiKey: apiKey.trim(),
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

const VALID_TYPES = new Set<NodeType>([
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
]);

function categoryForType(t: NodeType): NodeCategory {
  if (t === 'webhook' || t === 'schedule' || t === 'event') return 'trigger';
  if (t === 'condition' || t === 'branch' || t === 'delay') return 'logic';
  if (t === 'ai_transform') return 'ai';
  return 'action';
}

export async function generateWorkflowDraft(prompt: string): Promise<AiDraftWorkflow> {
  const ai = getClient();

  const systemInstruction = `You are FlowPilot's workflow architect.
Convert a user's natural-language automation request into a valid Directed Acyclic Graph (DAG) workflow draft.
Rules:
1. Exactly ONE trigger node first (type: "webhook", "schedule", or "event").
2. Available node types ONLY: webhook, schedule, event, condition, branch, delay, http_request, transform, email, database, ai_transform.
3. No cycles! Every edge source must lead downstream to a later node.
4. Keep between 3 and 7 well-structured nodes with clear human labels.
5. Lay out positions cleanly left-to-right starting at x: 80, y: 180 with ~300px horizontal spacing and branch offset +/- 120px vertically.
6. Provide a crisp 1-sentence "explanation" for every node so the human reviewer understands why it exists before approving.
7. Never include executable code, scripts, or secrets. Use template variables like {{trigger.amount}}, {{trigger.email}}, {{trigger.id}} where helpful.
8. For condition nodes, use safe expressions like "trigger.amount >= 500" or "trigger.priority == 'high'".
9. For http_request nodes, set testMode: true and use safe placeholder HTTPS endpoints like "https://httpbin.org/post".
10. Keep summary concise and helpful.`;

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    input: prompt,
    system_instruction: systemInstruction,
    generation_config: { thinking_level: 'low' },
    store: false,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          description: { type: 'string' },
          summary: { type: 'string' },
          notes: {
            type: 'array',
            items: { type: 'string' },
          },
          nodes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                type: {
                  type: 'string',
                  enum: [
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
                  ],
                },
                label: { type: 'string' },
                description: { type: 'string' },
                explanation: { type: 'string' },
                x: { type: 'number' },
                y: { type: 'number' },
                configJson: {
                  type: 'string',
                  description: 'JSON string of node configuration matching the node type.',
                },
                timeoutMs: { type: 'number' },
                maxRetries: { type: 'integer' },
              },
              required: ['id', 'type', 'label', 'explanation', 'x', 'y', 'configJson'],
            },
          },
          edges: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source: { type: 'string' },
                target: { type: 'string' },
                sourceHandle: {
                  type: 'string',
                  enum: ['default', 'true', 'false', 'error', 'case_a', 'case_b'],
                },
                label: { type: 'string' },
              },
              required: ['source', 'target', 'sourceHandle'],
            },
          },
        },
        required: ['name', 'description', 'summary', 'nodes', 'edges'],
      },
    },
  });

  const text = interaction.output_text?.trim();
  if (!text) {
    throw new Error('Gemini returned an empty response when generating the workflow draft.');
  }

  const parsed = JSON.parse(text) as {
    name: string;
    description: string;
    summary: string;
    notes?: string[];
    nodes: Array<{
      id: string;
      type: string;
      label: string;
      description?: string;
      explanation: string;
      x: number;
      y: number;
      configJson: string;
      timeoutMs?: number;
      maxRetries?: number;
    }>;
    edges: Array<{
      source: string;
      target: string;
      sourceHandle: WorkflowEdge['sourceHandle'];
      label?: string;
    }>;
  };

  const nodeIdMap = new Map<string, string>();
  const nodes = parsed.nodes.slice(0, 12).map((n, index) => {
    const safeType: NodeType = VALID_TYPES.has(n.type as NodeType) ? (n.type as NodeType) : 'transform';
    const cleanId = `ai_${index + 1}_${randomId('n').slice(-4)}`;
    nodeIdMap.set(n.id, cleanId);

    let config: Record<string, unknown> = {};
    try {
      const cfg = JSON.parse(n.configJson);
      if (cfg && typeof cfg === 'object' && !Array.isArray(cfg)) {
        config = cfg as Record<string, unknown>;
      }
    } catch {
      config = {};
    }

    if (safeType === 'http_request' && config.testMode === undefined) {
      config.testMode = true;
    }

    return {
      id: cleanId,
      type: safeType,
      category: categoryForType(safeType),
      label: String(n.label || safeType).slice(0, 64),
      description: n.description ? String(n.description).slice(0, 160) : '',
      explanation: String(n.explanation || 'Processes data in this workflow step.').slice(0, 260),
      position: {
        x: Math.max(40, Math.min(2200, Number.isFinite(n.x) ? Math.round(n.x) : 80 + index * 290)),
        y: Math.max(40, Math.min(900, Number.isFinite(n.y) ? Math.round(n.y) : 180)),
      },
      config,
      retryPolicy: {
        maxRetries: Math.max(0, Math.min(3, Number(n.maxRetries ?? (safeType === 'http_request' ? 2 : 0)))),
        backoffMs: 400,
      },
      timeoutMs: Math.max(1000, Math.min(30000, Number(n.timeoutMs ?? 8000))),
      onError: 'stop' as const,
    };
  });

  const edges: WorkflowEdge[] = [];
  for (const e of parsed.edges) {
    const src = nodeIdMap.get(e.source);
    const tgt = nodeIdMap.get(e.target);
    if (!src || !tgt || src === tgt) continue;
    edges.push({
      id: randomId('edge'),
      source: src,
      target: tgt,
      sourceHandle: e.sourceHandle || 'default',
      label: e.label || undefined,
    });
  }

  return {
    name: String(parsed.name || 'Generated Workflow').slice(0, 80),
    description: String(parsed.description || '').slice(0, 280),
    summary: String(parsed.summary || '').slice(0, 400),
    nodes,
    edges,
    notes: Array.isArray(parsed.notes) ? parsed.notes.slice(0, 5).map(String) : [],
  };
}

export async function runAiTransformNode(
  instruction: string,
  inputData: unknown
): Promise<{ summary: string; model: string }> {
  const ai = getClient();
  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: 'You are a concise data-processing step inside a workflow automation engine. Follow the instruction strictly and respond in plain text under 120 words.',
    input: `Instruction: ${instruction}\n\nData:\n${JSON.stringify(inputData, null, 2).slice(0, 6000)}`,
    generation_config: { thinking_level: 'low' },
    store: false,
  });

  const summary = interaction.output_text?.trim();
  if (!summary) {
    throw new Error('Gemini returned no output text for the AI Summarize node.');
  }
  return { summary, model: 'gemini-helium' };
}
