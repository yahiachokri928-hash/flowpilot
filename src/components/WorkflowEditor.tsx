import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Copy,
  Database,
  GitBranch,
  Globe,
  Loader2,
  Mail,
  Maximize2,
  Minus,
  Play,
  Plus,
  Redo2,
  Save,
  Shuffle,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  Webhook,
  X,
  Zap,
} from 'lucide-react';
import {
  NODE_CATALOG,
  type EdgeHandle,
  type GraphValidationResult,
  type NodeExecutionStatus,
  type NodeType,
  type UserRole,
  type Workflow,
  type WorkflowEdge,
  type WorkflowExecution,
  type WorkflowNode,
  type WorkflowStatus,
} from '../../shared/types.ts';
import { apiFetch, ApiError } from '../lib/api.ts';
import { executionStatusMeta, formatDuration } from '../lib/format.ts';

const NODE_WIDTH = 228;
const NODE_HEIGHT = 82;

function getNodeIcon(type: NodeType) {
  switch (type) {
    case 'webhook':
      return Webhook;
    case 'schedule':
      return Clock;
    case 'event':
      return Zap;
    case 'condition':
      return GitBranch;
    case 'branch':
      return Shuffle;
    case 'delay':
      return Clock;
    case 'http_request':
      return Globe;
    case 'transform':
      return Sliders;
    case 'email':
      return Mail;
    case 'database':
      return Database;
    case 'ai_transform':
      return Sparkles;
  }
}

function getCategoryAccent(category: WorkflowNode['category']) {
  switch (category) {
    case 'trigger':
      return { text: 'text-[#1D4ED8]', border: 'border-[#BFDBFE]', bg: 'bg-[#EFF6FF]' };
    case 'logic':
      return { text: 'text-[#B45309]', border: 'border-[#FDE68A]', bg: 'bg-[#FFFBEB]' };
    case 'ai':
      return { text: 'text-[#0F766E]', border: 'border-[#99F6E4]', bg: 'bg-[#F0FDFA]' };
    default:
      return { text: 'text-[#334155]', border: 'border-slate-200', bg: 'bg-slate-50' };
  }
}

function getHandlesForType(type: NodeType): EdgeHandle[] {
  const item = NODE_CATALOG.find((c) => c.type === type);
  return item?.outputs || ['default'];
}

function getHandleOffsetY(handle: EdgeHandle, total: number, index: number): number {
  if (total <= 1) return NODE_HEIGHT / 2;
  if (handle === 'true' || handle === 'case_a') return NODE_HEIGHT * 0.32;
  if (handle === 'false' || handle === 'case_b') return NODE_HEIGHT * 0.7;
  if (handle === 'error') return NODE_HEIGHT * 0.74;
  return ((index + 1) / (total + 1)) * NODE_HEIGHT;
}

function computeClientValidation(nodes: WorkflowNode[], edges: WorkflowEdge[]): GraphValidationResult {
  const issues: GraphValidationResult['issues'] = [];
  const map = new Map(nodes.map((n) => [n.id, n]));

  if (nodes.length === 0) {
    issues.push({ severity: 'error', code: 'EMPTY', message: 'Add at least one trigger node.' });
    return { valid: false, issues, executionOrder: [] };
  }
  const triggers = nodes.filter((n) => n.category === 'trigger');
  if (triggers.length === 0) {
    issues.push({ severity: 'error', code: 'NO_TRIGGER', message: 'Add a trigger node to start this workflow.' });
  }

  for (const n of nodes) {
    if (n.type === 'http_request' && !String(n.config.url || '').trim()) {
      issues.push({ severity: 'error', code: 'MISSING_URL', message: `"${n.label}" needs a URL.`, nodeId: n.id });
    }
    if (n.type === 'email' && !String(n.config.to || '').trim()) {
      issues.push({ severity: 'error', code: 'MISSING_TO', message: `"${n.label}" needs a recipient email.`, nodeId: n.id });
    }
    if (n.type === 'condition' && !String(n.config.expression || '').trim()) {
      issues.push({ severity: 'error', code: 'MISSING_EXPR', message: `"${n.label}" needs an expression.`, nodeId: n.id });
    }
    if (n.type === 'database' && !String(n.config.collection || '').trim()) {
      issues.push({ severity: 'error', code: 'MISSING_COL', message: `"${n.label}" needs a collection name.`, nodeId: n.id });
    }
  }

  const adj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const n of nodes) {
    adj.set(n.id, []);
    indeg.set(n.id, 0);
  }
  for (const e of edges) {
    if (!map.has(e.source) || !map.has(e.target) || e.source === e.target) continue;
    adj.get(e.source)!.push(e.target);
    indeg.set(e.target, (indeg.get(e.target) || 0) + 1);
  }

  const q: string[] = [];
  for (const [id, d] of indeg.entries()) {
    if (d === 0) q.push(id);
  }
  const order: string[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    order.push(cur);
    for (const nxt of adj.get(cur) || []) {
      const nd = (indeg.get(nxt) || 0) - 1;
      indeg.set(nxt, nd);
      if (nd === 0) q.push(nxt);
    }
  }
  if (order.length < nodes.length) {
    issues.push({ severity: 'error', code: 'CYCLE', message: 'Cycle detected: remove circular edge.' });
  }

  return {
    valid: !issues.some((i) => i.severity === 'error'),
    issues,
    executionOrder: order,
  };
}

interface EditorSnapshot {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export function WorkflowEditor({
  workflow,
  userRole,
  activeExecution,
  onBack,
  onSaved,
  onOpenAi,
  onNotify,
  onExecutionStarted,
}: {
  workflow: Workflow;
  userRole: UserRole;
  activeExecution: WorkflowExecution | null;
  onBack: () => void;
  onSaved: (updated: Workflow) => void;
  onOpenAi: () => void;
  onNotify: (kind: 'success' | 'error' | 'info', text: string) => void;
  onExecutionStarted: (exec: WorkflowExecution) => void;
}) {
  const canEdit = userRole === 'admin' || userRole === 'editor';

  const [name, setName] = useState(workflow.name);
  const [description, setDescription] = useState(workflow.description);
  const [status, setStatus] = useState<WorkflowStatus>(workflow.status);
  const [nodes, setNodes] = useState<WorkflowNode[]>(workflow.nodes);
  const [edges, setEdges] = useState<WorkflowEdge[]>(workflow.edges);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(workflow.nodes[0]?.id ?? null);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  // Undo / Redo stack
  const [history, setHistory] = useState<EditorSnapshot[]>([
    { nodes: structuredClone(workflow.nodes), edges: structuredClone(workflow.edges) },
  ]);
  const [historyIndex, setHistoryIndex] = useState(0);

  // Canvas viewport state
  const [zoom, setZoom] = useState(0.95);
  const [pan, setPan] = useState({ x: 30, y: 40 });
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const [panning, setPanning] = useState<{ startX: number; startY: number; origPanX: number; origPanY: number } | null>(
    null
  );
  const [connecting, setConnecting] = useState<{
    sourceId: string;
    sourceHandle: EdgeHandle;
    startX: number;
    startY: number;
    curX: number;
    curY: number;
  } | null>(null);

  // Toolbar UI state
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [showValidation, setShowValidation] = useState(false);
  const [showRunModal, setShowRunModal] = useState(false);
  const [showTraceDrawer, setShowTraceDrawer] = useState(false);
  const [mobilePaletteOpen, setMobilePaletteOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [jsonFieldDraft, setJsonFieldDraft] = useState<{ nodeId: string; key: string; text: string; error: string | null } | null>(null);
  const [payloadText, setPayloadText] = useState(
    JSON.stringify(
      {
        orderId: 'ORD-2094',
        customer: 'Meridian Freight',
        amount: 1250,
        segment: 'enterprise',
        email: 'ops@meridian.example',
        company: 'Meridian Freight',
      },
      null,
      2
    )
  );

  // Re-sync when switching workflows
  useEffect(() => {
    setName(workflow.name);
    setDescription(workflow.description);
    setStatus(workflow.status);
    setNodes(workflow.nodes);
    setEdges(workflow.edges);
    setSelectedNodeId(workflow.nodes[0]?.id ?? null);
    setSelectedEdgeId(null);
    setDirty(false);
    setHistory([{ nodes: structuredClone(workflow.nodes), edges: structuredClone(workflow.edges) }]);
    setHistoryIndex(0);
  }, [workflow.id]);

  // Show trace drawer when an execution starts for this workflow
  useEffect(() => {
    if (activeExecution && activeExecution.workflowId === workflow.id) {
      setShowTraceDrawer(true);
    }
  }, [activeExecution?.id, workflow.id]);

  const validation = useMemo(() => computeClientValidation(nodes, edges), [nodes, edges]);
  const selectedNode = useMemo(() => nodes.find((n) => n.id === selectedNodeId) ?? null, [nodes, selectedNodeId]);

  const nodeStatusMap = useMemo(() => {
    const m = new Map<string, NodeExecutionStatus>();
    if (activeExecution && activeExecution.workflowId === workflow.id) {
      for (const tr of activeExecution.nodeTraces) {
        m.set(tr.nodeId, tr.status);
      }
    }
    return m;
  }, [activeExecution, workflow.id]);

  const commitSnapshot = useCallback(
    (nextNodes: WorkflowNode[], nextEdges: WorkflowEdge[]) => {
      setNodes(nextNodes);
      setEdges(nextEdges);
      setDirty(true);
      setHistory((prev) => {
        const sliced = prev.slice(0, historyIndex + 1);
        const updated = [...sliced, { nodes: structuredClone(nextNodes), edges: structuredClone(nextEdges) }];
        if (updated.length > 40) updated.shift();
        setHistoryIndex(updated.length - 1);
        return updated;
      });
    },
    [historyIndex]
  );

  const handleUndo = useCallback(() => {
    if (historyIndex <= 0) return;
    const nextIdx = historyIndex - 1;
    const snap = history[nextIdx];
    if (!snap) return;
    setHistoryIndex(nextIdx);
    setNodes(structuredClone(snap.nodes));
    setEdges(structuredClone(snap.edges));
    setDirty(true);
  }, [history, historyIndex]);

  const handleRedo = useCallback(() => {
    if (historyIndex >= history.length - 1) return;
    const nextIdx = historyIndex + 1;
    const snap = history[nextIdx];
    if (!snap) return;
    setHistoryIndex(nextIdx);
    setNodes(structuredClone(snap.nodes));
    setEdges(structuredClone(snap.edges));
    setDirty(true);
  }, [history, historyIndex]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && selectedEdgeId) {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        const nextEdges = edges.filter((ed) => ed.id !== selectedEdgeId);
        commitSnapshot(nodes, nextEdges);
        setSelectedEdgeId(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleUndo, handleRedo, selectedEdgeId, edges, nodes, commitSnapshot]);

  const addNodeAt = (type: NodeType, clientX?: number, clientY?: number) => {
    if (!canEdit) return;
    const spec = NODE_CATALOG.find((c) => c.type === type);
    if (!spec) return;

    let x = 180 + (nodes.length % 4) * 260;
    let y = 140 + Math.floor(nodes.length / 4) * 140;

    if (clientX !== undefined && clientY !== undefined && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      x = Math.round(((clientX - rect.left - pan.x) / zoom - NODE_WIDTH / 2) / 20) * 20;
      y = Math.round(((clientY - rect.top - pan.y) / zoom - NODE_HEIGHT / 2) / 20) * 20;
    }

    const newNode: WorkflowNode = {
      id: `n_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      type: spec.type,
      category: spec.category,
      label: spec.name,
      description: spec.summary,
      position: { x: Math.max(20, x), y: Math.max(20, y) },
      config: structuredClone(spec.defaultConfig),
      retryPolicy: { maxRetries: type === 'http_request' ? 2 : 0, backoffMs: 300 },
      timeoutMs: spec.defaultTimeoutMs,
      onError: 'stop',
    };

    commitSnapshot([...nodes, newNode], edges);
    setSelectedNodeId(newNode.id);
    setSelectedEdgeId(null);
  };

  const updateSelectedNode = (patch: Partial<WorkflowNode>) => {
    if (!selectedNodeId) return;
    const next = nodes.map((n) => (n.id === selectedNodeId ? { ...n, ...patch } : n));
    setNodes(next);
    setDirty(true);
  };

  const deleteNode = (nodeId: string) => {
    if (!canEdit) return;
    const nextNodes = nodes.filter((n) => n.id !== nodeId);
    const nextEdges = edges.filter((e) => e.source !== nodeId && e.target !== nodeId);
    commitSnapshot(nextNodes, nextEdges);
    if (selectedNodeId === nodeId) setSelectedNodeId(nextNodes[0]?.id ?? null);
  };

  const deleteEdge = (edgeId: string) => {
    if (!canEdit) return;
    commitSnapshot(
      nodes,
      edges.filter((e) => e.id !== edgeId)
    );
    setSelectedEdgeId(null);
  };

  // Mouse handlers for drag / pan / connect
  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (draggingNode) {
      const dx = (e.clientX - draggingNode.startX) / zoom;
      const dy = (e.clientY - draggingNode.startY) / zoom;
      const nx = Math.max(0, Math.round((draggingNode.origX + dx) / 16) * 16);
      const ny = Math.max(0, Math.round((draggingNode.origY + dy) / 16) * 16);
      setNodes((prev) =>
        prev.map((n) => (n.id === draggingNode.id ? { ...n, position: { x: nx, y: ny } } : n))
      );
      setDirty(true);
    } else if (panning) {
      setPan({
        x: panning.origPanX + (e.clientX - panning.startX),
        y: panning.origPanY + (e.clientY - panning.startY),
      });
    } else if (connecting && canvasRef.current) {
      const rect = canvasRef.current.getBoundingClientRect();
      setConnecting({
        ...connecting,
        curX: (e.clientX - rect.left - pan.x) / zoom,
        curY: (e.clientY - rect.top - pan.y) / zoom,
      });
    }
  };

  const handleCanvasMouseUp = () => {
    if (draggingNode) {
      const movedNode = nodes.find((n) => n.id === draggingNode.id);
      const actuallyMoved =
        movedNode &&
        (movedNode.position.x !== draggingNode.origX || movedNode.position.y !== draggingNode.origY);
      setDraggingNode(null);
      if (actuallyMoved) {
        setHistory((prev) => {
          const sliced = prev.slice(0, historyIndex + 1);
          const updated = [...sliced, { nodes: structuredClone(nodes), edges: structuredClone(edges) }];
          if (updated.length > 40) updated.shift();
          setHistoryIndex(updated.length - 1);
          return updated;
        });
      }
    }
    setPanning(null);
    setConnecting(null);
  };

  const completeConnection = (targetId: string) => {
    if (!connecting || !canEdit) return;
    if (connecting.sourceId === targetId) {
      setConnecting(null);
      return;
    }
    const exists = edges.some(
      (e) =>
        e.source === connecting.sourceId &&
        e.target === targetId &&
        e.sourceHandle === connecting.sourceHandle
    );
    if (!exists) {
      const labelMap: Partial<Record<EdgeHandle, string>> = {
        true: 'True',
        false: 'False',
        error: 'On error',
        case_a: 'Case A',
        case_b: 'Case B',
      };
      const newEdge: WorkflowEdge = {
        id: `e_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        source: connecting.sourceId,
        target: targetId,
        sourceHandle: connecting.sourceHandle,
        label: labelMap[connecting.sourceHandle],
      };
      commitSnapshot(nodes, [...edges, newEdge]);
    }
    setConnecting(null);
  };

  const handleSave = async (overrideStatus?: WorkflowStatus): Promise<Workflow | null> => {
    if (!canEdit) return null;
    const targetStatus = overrideStatus ?? status;
    setSaving(true);
    try {
      const isNewUnsaved = workflow.id.startsWith('temp_');
      const res = isNewUnsaved
        ? await apiFetch<{ workflow: Workflow }>('/api/workflows', {
            method: 'POST',
            json: { name: name.trim() || 'Untitled Workflow', description, status: targetStatus, nodes, edges },
          })
        : await apiFetch<{ workflow: Workflow }>(`/api/workflows/${workflow.id}`, {
            method: 'PUT',
            json: { name: name.trim() || 'Untitled Workflow', description, status: targetStatus, nodes, edges },
          });
      setStatus(res.workflow.status);
      setDirty(false);
      onSaved(res.workflow);
      onNotify('success', `Saved "${res.workflow.name}" (v${res.workflow.version}).`);
      return res.workflow;
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to save workflow.');
      return null;
    } finally {
      setSaving(false);
    }
  };

  const handleRunTest = async () => {
    let parsedPayload: Record<string, unknown> = {};
    try {
      parsedPayload = JSON.parse(payloadText) as Record<string, unknown>;
    } catch {
      onNotify('error', 'Test payload must be valid JSON.');
      return;
    }

    setRunning(true);
    try {
      let targetWf = workflow;
      if (dirty || workflow.id.startsWith('temp_')) {
        const saved = await handleSave();
        if (!saved) {
          setRunning(false);
          return;
        }
        targetWf = saved;
      }
      const res = await apiFetch<{ execution: WorkflowExecution }>(
        `/api/workflows/${targetWf.id}/execute`,
        {
          method: 'POST',
          json: { payload: parsedPayload },
        }
      );
      setShowRunModal(false);
      setShowTraceDrawer(true);
      onExecutionStarted(res.execution);
      onNotify('info', `Execution ${res.execution.id} queued.`);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to start workflow execution.');
    } finally {
      setRunning(false);
    }
  };

  const fitToView = () => {
    if (nodes.length === 0 || !canvasRef.current) {
      setZoom(0.95);
      setPan({ x: 30, y: 40 });
      return;
    }
    const minX = Math.min(...nodes.map((n) => n.position.x));
    const maxX = Math.max(...nodes.map((n) => n.position.x + NODE_WIDTH));
    const minY = Math.min(...nodes.map((n) => n.position.y));
    const maxY = Math.max(...nodes.map((n) => n.position.y + NODE_HEIGHT));
    const rect = canvasRef.current.getBoundingClientRect();
    const scaleX = (rect.width - 100) / Math.max(200, maxX - minX);
    const scaleY = (rect.height - 100) / Math.max(150, maxY - minY);
    const nextZoom = Math.max(0.5, Math.min(1.15, Math.min(scaleX, scaleY)));
    setZoom(nextZoom);
    setPan({
      x: (rect.width - (maxX - minX) * nextZoom) / 2 - minX * nextZoom,
      y: (rect.height - (maxY - minY) * nextZoom) / 2 - minY * nextZoom,
    });
  };

  const webhookUrl = `${window.location.origin}/api/webhooks/${workflow.orgId}/${workflow.id}/${workflow.webhookKey}`;

  // Minimap bounds
  const mapBounds = useMemo(() => {
    if (nodes.length === 0) return { minX: 0, minY: 0, width: 1200, height: 600 };
    const minX = Math.min(0, ...nodes.map((n) => n.position.x)) - 60;
    const minY = Math.min(0, ...nodes.map((n) => n.position.y)) - 60;
    const maxX = Math.max(1000, ...nodes.map((n) => n.position.x + NODE_WIDTH)) + 60;
    const maxY = Math.max(500, ...nodes.map((n) => n.position.y + NODE_HEIGHT)) + 60;
    return { minX, minY, width: maxX - minX, height: maxY - minY };
  }, [nodes]);

  const errorCount = validation.issues.filter((i) => i.severity === 'error').length;

  return (
    <div className="fixed inset-0 z-40 flex flex-col bg-[#F8FAFC]">
      {/* Editor Top Bar */}
      <header className="h-14 shrink-0 bg-white border-b border-slate-200 px-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-[#0F172A] hover:bg-slate-100 rounded-md cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back</span>
          </button>
          <div className="h-5 w-px bg-slate-200 shrink-0" />
          <input
            type="text"
            value={name}
            disabled={!canEdit}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
            aria-label="Workflow name"
            className="font-display text-sm font-semibold text-[#0F172A] bg-transparent border border-transparent hover:border-slate-200 focus:border-[#1D4ED8] focus:bg-white focus:outline-none rounded px-2 py-1 min-w-[180px] max-w-xs truncate"
          />
          <select
            value={status}
            disabled={!canEdit}
            onChange={(e) => {
              setStatus(e.target.value as WorkflowStatus);
              setDirty(true);
            }}
            aria-label="Workflow status"
            className="text-xs font-medium text-slate-700 bg-slate-50 border border-slate-200 rounded-md px-2 py-1 focus:outline-none cursor-pointer"
          >
            <option value="draft">Draft</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
          </select>
          {dirty && <span className="text-[11px] text-[#B45309] hidden md:inline">Unsaved</span>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="hidden sm:flex items-center gap-0.5 border border-slate-200 rounded-md p-0.5 bg-white">
            <button
              type="button"
              disabled={historyIndex <= 0}
              onClick={handleUndo}
              className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-35 rounded cursor-pointer"
              title="Undo (Ctrl+Z)"
              aria-label="Undo"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              disabled={historyIndex >= history.length - 1}
              onClick={handleRedo}
              className="p-1.5 text-slate-600 hover:bg-slate-100 disabled:opacity-35 rounded cursor-pointer"
              title="Redo (Ctrl+Shift+Z)"
              aria-label="Redo"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              setMobilePaletteOpen((v) => !v);
              setMobileInspectorOpen(false);
            }}
            className="md:hidden inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            aria-label="Toggle node palette"
          >
            <Plus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Nodes</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMobileInspectorOpen((v) => !v);
              setMobilePaletteOpen(false);
            }}
            className="lg:hidden inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            aria-label="Toggle node inspector"
          >
            <Sliders className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Inspect</span>
          </button>

          <button
            type="button"
            onClick={() => setShowValidation((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md border cursor-pointer whitespace-nowrap ${
              errorCount > 0
                ? 'border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C]'
                : 'border-slate-200 bg-white text-[#15803D] hover:bg-slate-50'
            }`}
          >
            {errorCount > 0 ? <AlertCircle className="w-3.5 h-3.5" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{errorCount > 0 ? `${errorCount} issue${errorCount > 1 ? 's' : ''}` : 'Valid'}</span>
          </button>

          {canEdit && (
            <>
              <button
                type="button"
                onClick={onOpenAi}
                className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#1D4ED8] bg-white border border-[#BFDBFE] rounded-md hover:bg-[#EFF6FF] cursor-pointer whitespace-nowrap"
              >
                <Wand2 className="w-3.5 h-3.5" />
                <span>AI Draft</span>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">Save</span>
              </button>
              <button
                type="button"
                disabled={running || errorCount > 0}
                title={errorCount > 0 ? 'Resolve graph validation errors before running' : 'Execute workflow with test payload'}
                onClick={() => setShowRunModal(true)}
                className="inline-flex items-center gap-1.5 px-2.5 sm:px-3.5 py-1.5 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 rounded-md cursor-pointer whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Run Test</span>
              </button>
            </>
          )}
        </div>
      </header>

      {/* Main 3-pane Builder */}
      <div className="flex-1 flex min-h-0 overflow-hidden relative">
        {/* Mobile Backdrop */}
        {(mobilePaletteOpen || mobileInspectorOpen) && (
          <div
            className="fixed inset-0 top-14 bg-[#0F172A]/25 z-20 lg:hidden"
            onClick={() => {
              setMobilePaletteOpen(false);
              setMobileInspectorOpen(false);
            }}
          />
        )}

        {/* Left Node Palette (sticky on md+, slide-over drawer on mobile) */}
        <aside
          className={`${
            mobilePaletteOpen ? 'flex fixed top-14 bottom-0 left-0 z-30 shadow-xl' : 'hidden'
          } md:flex md:static md:shadow-none flex-col w-64 md:w-60 shrink-0 bg-white border-r border-slate-200 overflow-y-auto p-3 space-y-4 flow-scrollbar`}
        >
          <div className="flex items-center justify-between px-1.5">
            <span className="text-[11px] font-semibold text-slate-500">Drag or tap to add</span>
            <button
              type="button"
              onClick={() => setMobilePaletteOpen(false)}
              className="md:hidden p-1 text-slate-400 hover:text-[#0F172A]"
              aria-label="Close node palette"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          {(['trigger', 'logic', 'action', 'ai'] as const).map((cat) => (
            <div key={cat} className="space-y-1">
              <div className="text-[11px] font-medium text-slate-400 px-1.5 capitalize">{cat}</div>
              {NODE_CATALOG.filter((n) => n.category === cat).map((item) => {
                const Icon = getNodeIcon(item.type);
                const acc = getCategoryAccent(item.category);
                return (
                  <button
                    key={item.type}
                    type="button"
                    draggable={canEdit}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('application/flowpilot-node', item.type);
                    }}
                    onClick={() => {
                      addNodeAt(item.type);
                      setMobilePaletteOpen(false);
                    }}
                    disabled={!canEdit}
                    className="w-full flex items-start gap-2.5 p-2 rounded-lg border border-transparent hover:border-slate-200 hover:bg-slate-50 text-left transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <div className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${acc.bg} ${acc.text}`}>
                      <Icon className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#0F172A] truncate">{item.name}</div>
                      <div className="text-[11px] text-slate-500 line-clamp-1">{item.summary}</div>
                    </div>
                  </button>
                );
              })}
            </div>
          ))}
        </aside>

        {/* Center Canvas */}
        <div
          ref={canvasRef}
          className="flex-1 relative overflow-hidden flow-canvas-grid select-none"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget || (e.target as HTMLElement).dataset.canvasBg === 'true') {
              setSelectedEdgeId(null);
              setPanning({
                startX: e.clientX,
                startY: e.clientY,
                origPanX: pan.x,
                origPanY: pan.y,
              });
            }
          }}
          onMouseMove={handleCanvasMouseMove}
          onMouseUp={handleCanvasMouseUp}
          onMouseLeave={handleCanvasMouseUp}
          onWheel={(e) => {
            if (e.ctrlKey || e.metaKey) {
              e.preventDefault();
            }
            const delta = e.deltaY < 0 ? 0.06 : -0.06;
            setZoom((z) => Math.max(0.45, Math.min(1.5, Number((z + delta).toFixed(2)))));
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const type = e.dataTransfer.getData('application/flowpilot-node') as NodeType;
            if (type) addNodeAt(type, e.clientX, e.clientY);
          }}
        >
          {/* Transformed graph layer */}
          <div
            data-canvas-bg="true"
            style={{
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: '0 0',
              width: 3000,
              height: 1600,
            }}
            className="absolute top-0 left-0"
          >
            {/* SVG Connections */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none overflow-visible">
              {edges.map((edge) => {
                const src = nodes.find((n) => n.id === edge.source);
                const tgt = nodes.find((n) => n.id === edge.target);
                if (!src || !tgt) return null;
                const handles = getHandlesForType(src.type);
                const idx = Math.max(0, handles.indexOf(edge.sourceHandle));
                const sx = src.position.x + NODE_WIDTH;
                const sy = src.position.y + getHandleOffsetY(edge.sourceHandle, handles.length, idx);
                const tx = tgt.position.x;
                const ty = tgt.position.y + NODE_HEIGHT / 2;
                const cp = Math.max(60, Math.abs(tx - sx) * 0.45);
                const d = `M ${sx} ${sy} C ${sx + cp} ${sy}, ${tx - cp} ${ty}, ${tx} ${ty}`;
                const isSelected = selectedEdgeId === edge.id;
                const strokeColor = isSelected
                  ? '#1D4ED8'
                  : edge.sourceHandle === 'error'
                  ? '#DC2626'
                  : edge.sourceHandle === 'true'
                  ? '#16A34A'
                  : edge.sourceHandle === 'false'
                  ? '#D97706'
                  : '#94A3B8';

                const mx = (sx + tx) / 2;
                const my = (sy + ty) / 2;

                return (
                  <g key={edge.id} className="pointer-events-auto cursor-pointer" onClick={() => setSelectedEdgeId(edge.id)}>
                    <path d={d} stroke="transparent" strokeWidth={16} fill="none" />
                    <path d={d} stroke={strokeColor} strokeWidth={isSelected ? 2.5 : 1.75} fill="none" />
                    {(edge.label || isSelected) && (
                      <g transform={`translate(${mx}, ${my})`}>
                        <rect
                          x={-28}
                          y={-10}
                          width={56}
                          height={20}
                          rx={4}
                          fill="#FFFFFF"
                          stroke={isSelected ? '#1D4ED8' : '#E2E8F0'}
                        />
                        <text
                          textAnchor="middle"
                          y={3.5}
                          fontSize={10}
                          fill={isSelected ? '#1D4ED8' : '#475569'}
                          fontWeight={500}
                        >
                          {isSelected ? 'Delete ×' : edge.label}
                        </text>
                      </g>
                    )}
                  </g>
                );
              })}

              {/* Dragging new edge preview */}
              {connecting && (
                <path
                  d={`M ${connecting.startX} ${connecting.startY} C ${connecting.startX + 60} ${connecting.startY}, ${
                    connecting.curX - 60
                  } ${connecting.curY}, ${connecting.curX} ${connecting.curY}`}
                  stroke="#1D4ED8"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                  fill="none"
                />
              )}
            </svg>

            {/* Nodes */}
            {nodes.map((node) => {
              const Icon = getNodeIcon(node.type);
              const acc = getCategoryAccent(node.category);
              const isSelected = selectedNodeId === node.id;
              const runState = nodeStatusMap.get(node.id);
              const hasNodeError = validation.issues.some((i) => i.nodeId === node.id && i.severity === 'error');
              const handles = getHandlesForType(node.type);

              const borderClass =
                runState === 'running' || runState === 'retrying'
                  ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/20'
                  : runState === 'completed'
                  ? 'border-[#16A34A]'
                  : runState === 'failed'
                  ? 'border-[#DC2626]'
                  : isSelected
                  ? 'border-[#1D4ED8] ring-2 ring-[#1D4ED8]/15'
                  : hasNodeError
                  ? 'border-[#DC2626]'
                  : 'border-slate-200 hover:border-slate-300';

              return (
                <div
                  key={node.id}
                  style={{
                    left: node.position.x,
                    top: node.position.y,
                    width: NODE_WIDTH,
                    height: NODE_HEIGHT,
                  }}
                  onMouseDown={(e) => {
                    e.stopPropagation();
                    setSelectedNodeId(node.id);
                    setSelectedEdgeId(null);
                    if (canEdit) {
                      setDraggingNode({
                        id: node.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: node.position.x,
                        origY: node.position.y,
                      });
                    }
                  }}
                  onMouseUp={(e) => {
                    if (connecting && node.category !== 'trigger' && connecting.sourceId !== node.id) {
                      e.stopPropagation();
                      completeConnection(node.id);
                    }
                  }}
                  className={`absolute bg-white border rounded-lg shadow-xs px-3.5 py-2.5 flex flex-col justify-between transition-shadow cursor-grab active:cursor-grabbing ${borderClass} ${
                    connecting && node.category !== 'trigger' && connecting.sourceId !== node.id
                      ? 'hover:border-[#1D4ED8] hover:ring-2 hover:ring-[#1D4ED8]/25'
                      : ''
                  }`}
                >
                  {/* Input Port */}
                  {node.category !== 'trigger' && (
                    <button
                      type="button"
                      onMouseUp={(e) => {
                        e.stopPropagation();
                        completeConnection(node.id);
                      }}
                      title="Drop connection here"
                      aria-label={`Input port for ${node.label}`}
                      className="w-3.5 h-3.5 rounded-full bg-white border-2 border-slate-400 hover:border-[#1D4ED8] hover:scale-125 transition-transform absolute -left-[7px] top-1/2 -translate-y-1/2 cursor-crosshair"
                    />
                  )}

                  <div className="flex items-start gap-2.5 min-w-0">
                    <div className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 ${acc.bg} ${acc.text}`}>
                      <Icon className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-[#0F172A] truncate">{node.label}</div>
                      <div className="text-[11px] text-slate-400 font-mono truncate">{node.type}</div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-100">
                    <span className="text-slate-500 capitalize">{node.category}</span>
                    {runState ? (
                      <span className={`font-medium ${executionStatusMeta(runState).textClass}`}>
                        {executionStatusMeta(runState).label}
                      </span>
                    ) : (
                      <span className="text-slate-400 font-mono tabular-nums">
                        {Math.round(node.timeoutMs / 1000)}s max
                      </span>
                    )}
                  </div>

                  {/* Output Ports */}
                  {handles.map((handle, idx) => {
                    const topPx = getHandleOffsetY(handle, handles.length, idx);
                    const dotColor =
                      handle === 'true'
                        ? 'border-[#16A34A]'
                        : handle === 'false'
                        ? 'border-[#D97706]'
                        : handle === 'error'
                        ? 'border-[#DC2626]'
                        : 'border-slate-500';
                    return (
                      <button
                        key={handle}
                        type="button"
                        style={{ top: topPx }}
                        onMouseDown={(e) => {
                          e.stopPropagation();
                          if (!canEdit) return;
                          setConnecting({
                            sourceId: node.id,
                            sourceHandle: handle,
                            startX: node.position.x + NODE_WIDTH,
                            startY: node.position.y + topPx,
                            curX: node.position.x + NODE_WIDTH + 20,
                            curY: node.position.y + topPx,
                          });
                        }}
                        title={`Drag to connect (${handle})`}
                        aria-label={`Output ${handle} for ${node.label}`}
                        className={`w-3.5 h-3.5 rounded-full bg-white border-2 ${dotColor} hover:scale-125 transition-transform absolute -right-[7px] -translate-y-1/2 cursor-crosshair`}
                      />
                    );
                  })}
                </div>
              );
            })}
          </div>

          {/* Delete selected edge shortcut badge */}
          {selectedEdgeId && canEdit && (
            <div className="absolute top-3 left-1/2 -translate-x-1/2 bg-white border border-slate-200 rounded-lg shadow-xs px-3 py-1.5 flex items-center gap-2 text-xs">
              <span className="text-slate-600">Connection selected</span>
              <button
                type="button"
                onClick={() => deleteEdge(selectedEdgeId)}
                className="text-[#B91C1C] font-medium hover:underline cursor-pointer"
              >
                Remove
              </button>
            </div>
          )}

          {/* Validation Popover */}
          {showValidation && (
            <div className="absolute top-3 right-3 w-80 bg-white border border-slate-200 rounded-lg shadow-md p-4 space-y-2.5 z-20">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-[#0F172A]">Graph Validation</h3>
                <button
                  type="button"
                  onClick={() => setShowValidation(false)}
                  className="text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              {validation.issues.length === 0 ? (
                <p className="text-xs text-[#15803D]">
                  Graph is a valid acyclic workflow with {validation.executionOrder.length} ordered nodes.
                </p>
              ) : (
                <ul className="space-y-1.5 max-h-48 overflow-y-auto">
                  {validation.issues.map((issue, idx) => (
                    <li
                      key={idx}
                      onClick={() => {
                        if (issue.nodeId) setSelectedNodeId(issue.nodeId);
                      }}
                      className={`text-xs p-2 rounded-md border ${
                        issue.severity === 'error'
                          ? 'bg-[#FEF2F2] border-[#FECACA] text-[#991B1B]'
                          : 'bg-[#FFFBEB] border-[#FDE68A] text-[#92400E]'
                      } ${issue.nodeId ? 'cursor-pointer hover:opacity-90' : ''}`}
                    >
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Bottom-left zoom toolbar */}
          <div className="absolute bottom-4 left-4 flex items-center gap-1 bg-white border border-slate-200 rounded-lg p-1 shadow-xs">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.45, Number((z - 0.1).toFixed(2))))}
              className="p-1.5 text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
              aria-label="Zoom out"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            <span className="px-2 text-[11px] font-mono tabular-nums text-slate-600">
              {Math.round(zoom * 100)}%
            </span>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(1.5, Number((z + 0.1).toFixed(2))))}
              className="p-1.5 text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
              aria-label="Zoom in"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            <div className="h-4 w-px bg-slate-200 mx-0.5" />
            <button
              type="button"
              onClick={fitToView}
              className="p-1.5 text-slate-600 hover:bg-slate-100 rounded cursor-pointer"
              title="Fit to view"
              aria-label="Fit to view"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Bottom-right Minimap */}
          <div className="hidden lg:block absolute bottom-4 right-4 w-44 h-24 bg-white/95 border border-slate-200 rounded-lg shadow-xs overflow-hidden p-1.5">
            <svg
              viewBox={`${mapBounds.minX} ${mapBounds.minY} ${mapBounds.width} ${mapBounds.height}`}
              className="w-full h-full"
            >
              {edges.map((e) => {
                const s = nodes.find((n) => n.id === e.source);
                const t = nodes.find((n) => n.id === e.target);
                if (!s || !t) return null;
                return (
                  <line
                    key={e.id}
                    x1={s.position.x + NODE_WIDTH}
                    y1={s.position.y + NODE_HEIGHT / 2}
                    x2={t.position.x}
                    y2={t.position.y + NODE_HEIGHT / 2}
                    stroke="#94A3B8"
                    strokeWidth={12}
                  />
                );
              })}
              {nodes.map((n) => (
                <rect
                  key={n.id}
                  x={n.position.x}
                  y={n.position.y}
                  width={NODE_WIDTH}
                  height={NODE_HEIGHT}
                  rx={12}
                  fill={n.id === selectedNodeId ? '#1D4ED8' : '#0F172A'}
                  opacity={n.id === selectedNodeId ? 0.85 : 0.35}
                />
              ))}
            </svg>
          </div>
        </div>

        {/* Right Node Inspector (sticky on lg+, slide-over drawer on mobile/tablet) */}
        <aside
          className={`${
            mobileInspectorOpen ? 'flex fixed top-14 bottom-0 right-0 z-30 shadow-xl' : 'hidden'
          } lg:flex lg:static lg:shadow-none w-80 max-w-[90vw] shrink-0 bg-white border-l border-slate-200 overflow-y-auto p-4 flex-col flow-scrollbar`}
        >
          <div className="flex lg:hidden items-center justify-between pb-3 mb-3 border-b border-slate-100">
            <span className="text-xs font-semibold text-[#0F172A]">Node Inspector</span>
            <button
              type="button"
              onClick={() => setMobileInspectorOpen(false)}
              className="p-1 text-slate-400 hover:text-[#0F172A]"
              aria-label="Close inspector"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          {selectedNode ? (
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100">
                <div>
                  <div className="text-[11px] font-mono text-slate-400">
                    {selectedNode.category} / {selectedNode.type}
                  </div>
                  <h3 className="text-sm font-semibold text-[#0F172A] mt-0.5">{selectedNode.label}</h3>
                </div>
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => deleteNode(selectedNode.id)}
                    className="p-1.5 text-slate-400 hover:text-[#DC2626] hover:bg-[#FEF2F2] rounded cursor-pointer"
                    title="Delete node"
                    aria-label="Delete selected node"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Label</label>
                <input
                  type="text"
                  disabled={!canEdit}
                  value={selectedNode.label}
                  onChange={(e) => updateSelectedNode({ label: e.target.value })}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>

              {/* Type-specific configuration */}
              {selectedNode.type === 'webhook' && !workflow.id.startsWith('temp_') && (
                <div className="space-y-1.5">
                  <label className="block text-[11px] font-medium text-slate-600">Webhook Endpoint URL</label>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      readOnly
                      value={webhookUrl}
                      className="flex-1 px-2.5 py-1.5 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded-md text-slate-600 truncate"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(webhookUrl);
                        onNotify('success', 'Webhook URL copied.');
                      }}
                      className="p-1.5 border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                      aria-label="Copy webhook URL"
                    >
                      <Copy className="w-3.5 h-3.5 text-slate-600" />
                    </button>
                  </div>
                </div>
              )}

              {selectedNode.type === 'schedule' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Cron Expression</label>
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={String(selectedNode.config.cron || '')}
                    onChange={(e) =>
                      updateSelectedNode({ config: { ...selectedNode.config, cron: e.target.value } })
                    }
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
              )}

              {selectedNode.type === 'event' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Event Topic</label>
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={String(selectedNode.config.topic || '')}
                    onChange={(e) =>
                      updateSelectedNode({ config: { ...selectedNode.config, topic: e.target.value } })
                    }
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
              )}

              {selectedNode.type === 'condition' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Expression (no eval)
                  </label>
                  <input
                    type="text"
                    disabled={!canEdit}
                    value={String(selectedNode.config.expression || '')}
                    onChange={(e) =>
                      updateSelectedNode({ config: { ...selectedNode.config, expression: e.target.value } })
                    }
                    placeholder="trigger.amount >= 500"
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                  />
                  <p className="text-[11px] text-slate-400 mt-1">
                    Supports ==, !=, &gt;=, &lt;=, contains, exists, and/or.
                  </p>
                </div>
              )}

              {selectedNode.type === 'branch' && (
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Field Path</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      value={String(selectedNode.config.field || '')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, field: e.target.value } })
                      }
                      className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Case A</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={String(selectedNode.config.caseAValue || '')}
                        onChange={(e) =>
                          updateSelectedNode({ config: { ...selectedNode.config, caseAValue: e.target.value } })
                        }
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Case B</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={String(selectedNode.config.caseBValue || '')}
                        onChange={(e) =>
                          updateSelectedNode({ config: { ...selectedNode.config, caseBValue: e.target.value } })
                        }
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                </div>
              )}

              {selectedNode.type === 'delay' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">Delay (ms, max 5000)</label>
                  <input
                    type="number"
                    min={50}
                    max={5000}
                    disabled={!canEdit}
                    value={Number(selectedNode.config.durationMs ?? 400)}
                    onChange={(e) =>
                      updateSelectedNode({
                        config: { ...selectedNode.config, durationMs: Number(e.target.value) },
                      })
                    }
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
              )}

              {selectedNode.type === 'http_request' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-3 gap-2">
                    <select
                      disabled={!canEdit}
                      value={String(selectedNode.config.method || 'POST')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, method: e.target.value } })
                      }
                      className="px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="GET">GET</option>
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                      <option value="PATCH">PATCH</option>
                    </select>
                    <input
                      type="text"
                      disabled={!canEdit}
                      value={String(selectedNode.config.url || '')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, url: e.target.value } })
                      }
                      placeholder="https://..."
                      className="col-span-2 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Body Template</label>
                    <textarea
                      rows={3}
                      disabled={!canEdit}
                      value={String(selectedNode.config.bodyTemplate || '')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, bodyTemplate: e.target.value } })
                      }
                      className="w-full px-2.5 py-1.5 text-[11px] font-mono border border-slate-300 rounded-md resize-none"
                    />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={selectedNode.config.testMode !== false}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, testMode: e.target.checked } })
                      }
                    />
                    <span>Sandbox test mode (simulate 200 OK)</span>
                  </label>
                </div>
              )}

              {selectedNode.type === 'email' && (
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Recipient</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      value={String(selectedNode.config.to || '')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, to: e.target.value } })
                      }
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Subject</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      value={String(selectedNode.config.subject || '')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, subject: e.target.value } })
                      }
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Message Body</label>
                    <textarea
                      rows={3}
                      disabled={!canEdit}
                      value={String(selectedNode.config.body || '')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, body: e.target.value } })
                      }
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md resize-none"
                    />
                  </div>
                </div>
              )}

              {selectedNode.type === 'transform' && (
                <div>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    Output Mapping (JSON)
                  </label>
                  <textarea
                    rows={6}
                    disabled={!canEdit}
                    value={
                      jsonFieldDraft?.nodeId === selectedNode.id && jsonFieldDraft.key === 'mapping'
                        ? jsonFieldDraft.text
                        : JSON.stringify(selectedNode.config.mapping ?? {}, null, 2)
                    }
                    onChange={(e) => {
                      const raw = e.target.value;
                      try {
                        const parsed = JSON.parse(raw) as unknown;
                        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                          setJsonFieldDraft({ nodeId: selectedNode.id, key: 'mapping', text: raw, error: 'Must be a JSON object.' });
                          return;
                        }
                        setJsonFieldDraft({ nodeId: selectedNode.id, key: 'mapping', text: raw, error: null });
                        updateSelectedNode({ config: { ...selectedNode.config, mapping: parsed } });
                      } catch {
                        setJsonFieldDraft({ nodeId: selectedNode.id, key: 'mapping', text: raw, error: 'Invalid JSON syntax.' });
                      }
                    }}
                    className="w-full px-2.5 py-1.5 text-[11px] font-mono border border-slate-300 rounded-md resize-y"
                  />
                  {jsonFieldDraft?.nodeId === selectedNode.id &&
                    jsonFieldDraft.key === 'mapping' &&
                    jsonFieldDraft.error && (
                      <p className="text-[11px] text-[#B91C1C] mt-1">{jsonFieldDraft.error}</p>
                    )}
                  <p className="text-[11px] text-slate-400 mt-1">
                    Use {'{{trigger.field}}'} or {'{{steps.nodeId.field}}'}.
                  </p>
                </div>
              )}

              {selectedNode.type === 'database' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Operation</label>
                      <select
                        disabled={!canEdit}
                        value={String(selectedNode.config.operation || 'insert')}
                        onChange={(e) =>
                          updateSelectedNode({ config: { ...selectedNode.config, operation: e.target.value } })
                        }
                        className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                      >
                        <option value="insert">Insert</option>
                        <option value="query">Query</option>
                        <option value="delete">Delete</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Collection</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={String(selectedNode.config.collection || '')}
                        onChange={(e) =>
                          updateSelectedNode({ config: { ...selectedNode.config, collection: e.target.value } })
                        }
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                  </div>
                  {String(selectedNode.config.operation || 'insert') === 'insert' && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">
                        Document Template (JSON)
                      </label>
                      <textarea
                        rows={5}
                        disabled={!canEdit}
                        value={
                          jsonFieldDraft?.nodeId === selectedNode.id && jsonFieldDraft.key === 'documentTemplate'
                            ? jsonFieldDraft.text
                            : JSON.stringify(selectedNode.config.documentTemplate ?? {}, null, 2)
                        }
                        onChange={(e) => {
                          const raw = e.target.value;
                          try {
                            const parsed = JSON.parse(raw) as unknown;
                            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                              setJsonFieldDraft({ nodeId: selectedNode.id, key: 'documentTemplate', text: raw, error: 'Must be a JSON object.' });
                              return;
                            }
                            setJsonFieldDraft({ nodeId: selectedNode.id, key: 'documentTemplate', text: raw, error: null });
                            updateSelectedNode({ config: { ...selectedNode.config, documentTemplate: parsed } });
                          } catch {
                            setJsonFieldDraft({ nodeId: selectedNode.id, key: 'documentTemplate', text: raw, error: 'Invalid JSON syntax.' });
                          }
                        }}
                        className="w-full px-2.5 py-1.5 text-[11px] font-mono border border-slate-300 rounded-md resize-y"
                      />
                      {jsonFieldDraft?.nodeId === selectedNode.id &&
                        jsonFieldDraft.key === 'documentTemplate' &&
                        jsonFieldDraft.error && (
                          <p className="text-[11px] text-[#B91C1C] mt-1">{jsonFieldDraft.error}</p>
                        )}
                    </div>
                  )}
                  {String(selectedNode.config.operation || 'insert') === 'delete' && (
                    <div>
                      <label className="block text-[11px] font-medium text-slate-600 mb-1">Target Record ID</label>
                      <input
                        type="text"
                        disabled={!canEdit}
                        value={String(selectedNode.config.targetId || '')}
                        onChange={(e) =>
                          updateSelectedNode({ config: { ...selectedNode.config, targetId: e.target.value } })
                        }
                        placeholder="{{trigger.recordId}}"
                        className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                      />
                    </div>
                  )}
                </div>
              )}

              {selectedNode.type === 'ai_transform' && (
                <div className="space-y-2.5">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Gemini Instruction</label>
                    <textarea
                      rows={3}
                      disabled={!canEdit}
                      value={String(selectedNode.config.instruction || '')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, instruction: e.target.value } })
                      }
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md resize-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600 mb-1">Input Field Path</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      value={String(selectedNode.config.inputField || 'trigger')}
                      onChange={(e) =>
                        updateSelectedNode({ config: { ...selectedNode.config, inputField: e.target.value } })
                      }
                      placeholder="trigger"
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
              )}

              {/* Execution Policy */}
              <div className="pt-3 border-t border-slate-100 space-y-3">
                <div className="text-[11px] font-semibold text-slate-500">Reliability Policy</div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Max Retries</label>
                    <input
                      type="number"
                      min={0}
                      max={5}
                      disabled={!canEdit}
                      value={selectedNode.retryPolicy.maxRetries}
                      onChange={(e) =>
                        updateSelectedNode({
                          retryPolicy: { ...selectedNode.retryPolicy, maxRetries: Number(e.target.value) },
                        })
                      }
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">Timeout (ms)</label>
                    <input
                      type="number"
                      min={500}
                      max={30000}
                      step={500}
                      disabled={!canEdit}
                      value={selectedNode.timeoutMs}
                      onChange={(e) => updateSelectedNode({ timeoutMs: Number(e.target.value) })}
                      className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">On Error</label>
                  <select
                    disabled={!canEdit}
                    value={selectedNode.onError}
                    onChange={(e) =>
                      updateSelectedNode({ onError: e.target.value as WorkflowNode['onError'] })
                    }
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                  >
                    <option value="stop">Stop workflow</option>
                    <option value="continue">Continue next step</option>
                    <option value="error_branch">Route to error branch</option>
                  </select>
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="pb-3 border-b border-slate-100">
                <h3 className="text-sm font-semibold text-[#0F172A]">Workflow Details</h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Select a node on the canvas to configure step parameters, retries, and timeouts.
                </p>
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-600 mb-1">Description</label>
                <textarea
                  rows={4}
                  disabled={!canEdit}
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    setDirty(true);
                  }}
                  placeholder="Describe what this workflow automates…"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md resize-none"
                />
              </div>
            </div>
          )}
        </aside>
      </div>

      {/* Live Execution Drawer */}
      {showTraceDrawer && activeExecution && activeExecution.workflowId === workflow.id && (
        <div className="h-52 shrink-0 bg-white border-t border-slate-200 flex flex-col">
          <div className="px-4 py-2 border-b border-slate-100 flex items-center justify-between">
            <div className="flex items-center gap-3 text-xs">
              <span className="font-semibold text-[#0F172A]">Live Execution Trace</span>
              <span className="font-mono text-slate-400">{activeExecution.id}</span>
              <span className={`font-medium ${executionStatusMeta(activeExecution.status).textClass}`}>
                {executionStatusMeta(activeExecution.status).label}
              </span>
              <span className="font-mono tabular-nums text-slate-500">
                {formatDuration(activeExecution.durationMs)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setShowTraceDrawer(false)}
              className="text-slate-400 hover:text-[#0F172A] cursor-pointer"
              aria-label="Close trace drawer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-2.5 font-mono text-[11px] space-y-1 bg-[#F8FAFC] flow-scrollbar">
            {activeExecution.logs.length === 0 ? (
              <div className="text-slate-400">Waiting for worker logs…</div>
            ) : (
              activeExecution.logs.map((entry) => (
                <div key={entry.id} className="flex items-start gap-3">
                  <span className="text-slate-400 tabular-nums shrink-0">
                    {new Date(entry.timestamp).toLocaleTimeString()}
                  </span>
                  <span
                    className={`uppercase w-11 shrink-0 ${
                      entry.level === 'error'
                        ? 'text-[#B91C1C]'
                        : entry.level === 'warn'
                        ? 'text-[#B45309]'
                        : 'text-slate-500'
                    }`}
                  >
                    {entry.level}
                  </span>
                  <span className="text-[#0F172A]">{entry.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Run Test Modal */}
      {showRunModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#0F172A]/40 p-4">
          <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[#0F172A]">Run Test Execution</h3>
              <button
                type="button"
                onClick={() => setShowRunModal(false)}
                className="text-slate-400 hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <label className="block text-xs font-medium text-slate-700">
                Sample Trigger Payload (JSON)
              </label>
              <textarea
                rows={8}
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowRunModal(false)}
                className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() => void handleRunTest()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg cursor-pointer"
              >
                {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                <span>Start Execution</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
