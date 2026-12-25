import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  GitBranch,
  LayoutDashboard,
  LogOut,
  Menu,
  Plug,
  Settings,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AiDraftWorkflow,
  DashboardMetrics,
  Organization,
  PublicIntegration,
  PublicUser,
  Workflow,
  WorkflowExecution,
  WsServerEvent,
} from '../shared/types.ts';
import { AiAssistantModal } from './components/AiAssistantModal.tsx';
import { AuthView } from './components/AuthView.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { IntegrationsView } from './components/IntegrationsView.tsx';
import { MonitoringView } from './components/MonitoringView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { ToastStack, type ToastMessage } from './components/Toast.tsx';
import { WorkflowEditor } from './components/WorkflowEditor.tsx';
import { WorkflowsView } from './components/WorkflowsView.tsx';
import {
  apiFetch,
  ApiError,
  logoutSession,
  restoreSession,
  setAuthToken,
  setSessionLostHandler,
} from './lib/api.ts';
import { useRealtime } from './lib/useRealtime.ts';

type NavSection = 'dashboard' | 'workflows' | 'monitoring' | 'integrations' | 'settings';

export default function App() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [org, setOrg] = useState<Organization | null>(null);
  const [section, setSection] = useState<NavSection>('dashboard');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [executions, setExecutions] = useState<WorkflowExecution[]>([]);
  const [integrations, setIntegrations] = useState<PublicIntegration[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  const [editingWorkflow, setEditingWorkflow] = useState<Workflow | null>(null);
  const [activeExecution, setActiveExecution] = useState<WorkflowExecution | null>(null);
  const [selectedExecutionId, setSelectedExecutionId] = useState<string | null>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const [restoringSession, setRestoringSession] = useState(true);

  const notify = useCallback((kind: ToastMessage['kind'], text: string) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    setLoadingData(true);
    try {
      const [m, wfRes, exRes, intRes] = await Promise.all([
        apiFetch<DashboardMetrics>('/api/dashboard/metrics'),
        apiFetch<{ workflows: Workflow[] }>('/api/workflows'),
        apiFetch<{ executions: WorkflowExecution[] }>('/api/executions'),
        apiFetch<{ integrations: PublicIntegration[] }>('/api/integrations'),
      ]);
      setMetrics(m);
      setWorkflows(wfRes.workflows);
      setExecutions(exRes.executions);
      setIntegrations(intRes.integrations);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthToken(null);
        setToken(null);
        setUser(null);
        setOrg(null);
        return;
      }
      notify('error', err instanceof ApiError ? err.message : 'Unable to refresh workspace data.');
    } finally {
      setLoadingData(false);
    }
  }, [notify]);

  useEffect(() => {
    if (token) {
      void loadWorkspaceData();
    }
  }, [token, loadWorkspaceData]);

  const handleRealtimeEvent = useCallback((event: WsServerEvent) => {
    if (event.type === 'execution:started') {
      setExecutions((prev) =>
        prev.some((e) => e.id === event.execution.id)
          ? prev.map((e) => (e.id === event.execution.id ? event.execution : e))
          : [event.execution, ...prev]
      );
      setActiveExecution((cur) => (cur?.id === event.execution.id || !cur ? event.execution : cur));
    } else if (event.type === 'execution:node_updated') {
      setExecutions((prev) =>
        prev.map((ex) => {
          if (ex.id !== event.executionId) return ex;
          const traces = ex.nodeTraces.some((t) => t.nodeId === event.trace.nodeId)
            ? ex.nodeTraces.map((t) => (t.nodeId === event.trace.nodeId ? event.trace : t))
            : [...ex.nodeTraces, event.trace];
          return { ...ex, nodeTraces: traces };
        })
      );
      setActiveExecution((cur) => {
        if (!cur || cur.id !== event.executionId) return cur;
        const traces = cur.nodeTraces.some((t) => t.nodeId === event.trace.nodeId)
          ? cur.nodeTraces.map((t) => (t.nodeId === event.trace.nodeId ? event.trace : t))
          : [...cur.nodeTraces, event.trace];
        return { ...cur, nodeTraces: traces };
      });
    } else if (event.type === 'execution:log') {
      setExecutions((prev) =>
        prev.map((ex) => {
          if (ex.id !== event.executionId) return ex;
          if (ex.logs.some((l) => l.id === event.entry.id)) return ex;
          return { ...ex, logs: [...ex.logs, event.entry] };
        })
      );
      setActiveExecution((cur) => {
        if (!cur || cur.id !== event.executionId) return cur;
        if (cur.logs.some((l) => l.id === event.entry.id)) return cur;
        return { ...cur, logs: [...cur.logs, event.entry] };
      });
    } else if (event.type === 'execution:completed') {
      setExecutions((prev) =>
        prev.some((e) => e.id === event.execution.id)
          ? prev.map((e) => (e.id === event.execution.id ? event.execution : e))
          : [event.execution, ...prev]
      );
      setActiveExecution((cur) => (cur?.id === event.execution.id ? event.execution : cur));
      void apiFetch<DashboardMetrics>('/api/dashboard/metrics')
        .then(setMetrics)
        .catch(() => {});
    } else if (event.type === 'workflow:updated') {
      setWorkflows((prev) =>
        prev.some((w) => w.id === event.workflow.id)
          ? prev.map((w) => (w.id === event.workflow.id ? event.workflow : w))
          : [event.workflow, ...prev]
      );
    } else if (event.type === 'activity:created') {
      setMetrics((prev) => {
        if (!prev) return prev;
        if (prev.activityFeed.some((a) => a.id === event.activity.id)) return prev;
        return { ...prev, activityFeed: [event.activity, ...prev.activityFeed].slice(0, 12) };
      });
    }
  }, []);

  const { connected: wsConnected } = useRealtime(token, handleRealtimeEvent);

  const handleAuthenticated = (payload: { token: string; user: PublicUser; organization: Organization }) => {
    setAuthToken(payload.token);
    setToken(payload.token);
    setUser(payload.user);
    setOrg(payload.organization);
    setSection('dashboard');
  };

  const handleLogout = useCallback(() => {
    void logoutSession();
    setAuthToken(null);
    setToken(null);
    setUser(null);
    setOrg(null);
    setEditingWorkflow(null);
    setActiveExecution(null);
    setMetrics(null);
    setWorkflows([]);
    setExecutions([]);
    setIntegrations([]);
  }, []);

  useEffect(() => {
    let active = true;
    setSessionLostHandler(() => {
      handleLogout();
    });
    void restoreSession()
      .then((session) => {
        if (!active || !session) return;
        setAuthToken(session.token);
        setToken(session.token);
        setUser(session.user);
        setOrg(session.organization);
      })
      .finally(() => {
        if (active) setRestoringSession(false);
      });
    return () => {
      active = false;
      setSessionLostHandler(null);
    };
  }, [handleLogout]);

  const handleCreateBlankWorkflow = () => {
    if (!org || !user) return;
    const tempWf: Workflow = {
      id: `temp_${Date.now()}`,
      orgId: org.id,
      name: 'Untitled Workflow',
      description: '',
      status: 'draft',
      version: 1,
      webhookKey: 'pending',
      tags: [],
      createdBy: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      nodes: [
        {
          id: 'n_start_webhook',
          type: 'webhook',
          category: 'trigger',
          label: 'Webhook Trigger',
          description: 'Receives HTTP POST event payloads.',
          position: { x: 100, y: 180 },
          config: { method: 'POST', requireSignature: false },
          retryPolicy: { maxRetries: 0, backoffMs: 300 },
          timeoutMs: 5000,
          onError: 'stop',
        },
        {
          id: 'n_start_transform',
          type: 'transform',
          category: 'action',
          label: 'Transform Payload',
          description: 'Shapes incoming JSON fields.',
          position: { x: 420, y: 180 },
          config: {
            mapping: {
              reference: '{{trigger.orderId}}',
              summary: 'Received event',
            },
          },
          retryPolicy: { maxRetries: 0, backoffMs: 300 },
          timeoutMs: 3000,
          onError: 'stop',
        },
      ],
      edges: [
        {
          id: 'e_init_1',
          source: 'n_start_webhook',
          target: 'n_start_transform',
          sourceHandle: 'default',
        },
      ],
    };
    setEditingWorkflow(tempWf);
  };

  const handleApplyAiDraft = (draft: AiDraftWorkflow) => {
    if (!org || !user) return;
    const draftWorkflow: Workflow = {
      id: `temp_${Date.now()}`,
      orgId: org.id,
      name: draft.name,
      description: draft.description,
      status: 'draft',
      version: 1,
      webhookKey: 'pending',
      tags: ['ai-draft'],
      createdBy: user.id,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      nodes: draft.nodes.map(({ explanation: _ignored, ...node }) => node),
      edges: draft.edges,
    };
    setAiOpen(false);
    setEditingWorkflow(draftWorkflow);
    notify('info', 'AI draft loaded for review. Click Save when ready.');
  };

  const handleRunWorkflow = async (wf: Workflow) => {
    try {
      const res = await apiFetch<{ execution: WorkflowExecution }>(`/api/workflows/${wf.id}/execute`, {
        method: 'POST',
        json: {
          payload: {
            orderId: `ORD-${Math.floor(1000 + Math.random() * 9000)}`,
            customer: 'Atlas Supply',
            amount: 980,
            segment: 'enterprise',
            email: 'ops@atlas.example',
            company: 'Atlas Supply',
          },
        },
      });
      setSelectedExecutionId(res.execution.id);
      setActiveExecution(res.execution);
      setSection('monitoring');
      notify('info', `Queued execution ${res.execution.id}.`);
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Unable to execute workflow.');
    }
  };

  const refreshMetricsQuietly = () => {
    void apiFetch<DashboardMetrics>('/api/dashboard/metrics')
      .then(setMetrics)
      .catch(() => {});
  };

  const handleDuplicateWorkflow = async (wf: Workflow) => {
    try {
      const res = await apiFetch<{ workflow: Workflow }>(`/api/workflows/${wf.id}/duplicate`, {
        method: 'POST',
      });
      setWorkflows((prev) => [res.workflow, ...prev]);
      refreshMetricsQuietly();
      notify('success', `Duplicated "${wf.name}".`);
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Unable to duplicate workflow.');
    }
  };

  const handleDeleteWorkflow = async (wf: Workflow) => {
    try {
      await apiFetch(`/api/workflows/${wf.id}`, { method: 'DELETE' });
      setWorkflows((prev) => prev.filter((w) => w.id !== wf.id));
      refreshMetricsQuietly();
      notify('success', `Deleted "${wf.name}".`);
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Unable to delete workflow.');
    }
  };

  const handleToggleWorkflowStatus = async (wf: Workflow) => {
    const nextStatus = wf.status === 'active' ? 'paused' : 'active';
    try {
      const res = await apiFetch<{ workflow: Workflow }>(`/api/workflows/${wf.id}`, {
        method: 'PUT',
        json: {
          name: wf.name,
          description: wf.description,
          status: nextStatus,
          nodes: wf.nodes,
          edges: wf.edges,
          tags: wf.tags,
        },
      });
      setWorkflows((prev) => prev.map((w) => (w.id === wf.id ? res.workflow : w)));
      notify('success', `"${wf.name}" is now ${nextStatus}.`);
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Unable to change workflow status.');
    }
  };

  const handleRetryExecution = async (execId: string) => {
    try {
      const res = await apiFetch<{ execution: WorkflowExecution }>(`/api/executions/${execId}/retry`, {
        method: 'POST',
      });
      setSelectedExecutionId(res.execution.id);
      setActiveExecution(res.execution);
      notify('info', `Replaying execution as ${res.execution.id}.`);
    } catch (err) {
      notify('error', err instanceof ApiError ? err.message : 'Unable to retry execution.');
    }
  };

  if (restoringSession) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#F8FAFC] text-slate-500 gap-3">
        <svg width="28" height="28" viewBox="0 0 28 28" fill="none" aria-hidden="true">
          <rect width="28" height="28" rx="6" fill="#0F172A" />
          <path d="M7 9.5H14.5L17.5 14L21 14" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          <path d="M7 18.5H13L15.5 14" stroke="#60A5FA" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span className="text-xs font-medium">Restoring workspace session…</span>
      </div>
    );
  }

  if (!token || !user || !org) {
    return (
      <>
        <AuthView onAuthenticated={handleAuthenticated} onNotify={notify} />
        <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
      </>
    );
  }

  const navItems: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
    { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
    { id: 'workflows', label: 'Workflows', icon: GitBranch },
    { id: 'monitoring', label: 'Monitoring', icon: Activity },
    { id: 'integrations', label: 'Integrations', icon: Plug },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const sectionLabel = navItems.find((n) => n.id === section)?.label || 'Overview';

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-60 shrink-0 flex-col bg-white border-r border-slate-200 sticky top-0 h-screen">
        <div className="h-14 px-5 flex items-center gap-2.5 border-b border-slate-100">
          <svg width="24" height="24" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <rect width="28" height="28" rx="6" fill="#0F172A" />
            <path d="M7 9.5H14.5L17.5 14L21 14" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M7 18.5H13L15.5 14" stroke="#60A5FA" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="font-display text-base font-semibold tracking-tight text-[#0F172A] whitespace-nowrap">
            FlowPilot
          </span>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setSection(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-slate-100 text-[#0F172A]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-[#0F172A]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#1D4ED8]' : 'text-slate-400'}`} />
                <span>{item.label}</span>
              </button>
            );
          })}

          {(user.role === 'admin' || user.role === 'editor') && (
            <div className="pt-4 mt-4 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setAiOpen(true)}
                className="w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium text-[#1D4ED8] hover:bg-[#EFF6FF] rounded-lg transition-colors cursor-pointer whitespace-nowrap"
              >
                <Wand2 className="w-4 h-4 shrink-0" />
                <span>AI Assistant</span>
              </button>
            </div>
          )}
        </nav>

        <div className="p-3 border-t border-slate-100 space-y-2">
          <div className="px-2 flex items-center gap-2.5">
            {!avatarFailed ? (
              <img
                src="/src/assets/images/avatar_operator_portrait_1798154416466.jpg"
                alt={user.name}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
              />
            ) : (
              <div className="w-8 h-8 rounded-full bg-[#0F172A] text-white text-xs font-medium flex items-center justify-center shrink-0">
                {user.name.slice(0, 2).toUpperCase()}
              </div>
            )}
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[#0F172A] truncate">{user.name}</div>
              <div className="text-[11px] text-slate-500 capitalize truncate">
                {user.role} · {org.plan}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleLogout}
            className="w-full flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-[#B91C1C] hover:bg-slate-50 rounded-md transition-colors cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileNavOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-white border-r border-slate-200 flex flex-col h-full">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-100">
              <span className="font-display text-base font-semibold text-[#0F172A]">FlowPilot</span>
              <button
                type="button"
                onClick={() => setMobileNavOpen(false)}
                className="p-1.5 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {navItems.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSection(item.id);
                      setMobileNavOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      section === item.id ? 'bg-slate-100 text-[#0F172A]' : 'text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
              {(user.role === 'admin' || user.role === 'editor') && (
                <div className="pt-3 mt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setMobileNavOpen(false);
                      setAiOpen(true);
                    }}
                    className="w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium text-[#1D4ED8] rounded-lg hover:bg-[#EFF6FF]"
                  >
                    <Wand2 className="w-4 h-4" />
                    <span>AI Assistant</span>
                  </button>
                </div>
              )}
            </nav>
            <div className="p-3 border-t border-slate-100">
              <button
                type="button"
                onClick={handleLogout}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-[#B91C1C]"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
          <div className="flex-1 bg-[#0F172A]/30" onClick={() => setMobileNavOpen(false)} />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-4 sticky top-0 z-20">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen(true)}
              className="lg:hidden p-1.5 -ml-1.5 text-slate-600 hover:text-[#0F172A]"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0 truncate">
              <span className="text-slate-400 truncate hidden sm:inline">{org.name}</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="font-medium text-[#0F172A] truncate">{sectionLabel}</span>
            </div>
          </div>

          <div className="flex items-center gap-4 text-xs text-slate-500 shrink-0">
            <span className="hidden sm:inline whitespace-nowrap">
              {wsConnected ? 'Live stream active' : 'Connecting stream…'}
            </span>
          </div>
        </header>

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-7 max-w-[1440px] w-full mx-auto">
          {section === 'dashboard' && (
            <DashboardView
              metrics={metrics}
              loading={loadingData}
              onRefresh={() => void loadWorkspaceData()}
              onCreateWorkflow={handleCreateBlankWorkflow}
              onOpenAiAssistant={() => setAiOpen(true)}
              onOpenExecution={(exec) => {
                setSelectedExecutionId(exec.id);
                setSection('monitoring');
              }}
              onNavigateWorkflows={() => setSection('workflows')}
            />
          )}

          {section === 'workflows' && (
            <WorkflowsView
              workflows={workflows}
              userRole={user.role}
              loading={loadingData}
              onCreate={handleCreateBlankWorkflow}
              onOpenAi={() => setAiOpen(true)}
              onEdit={(wf) => setEditingWorkflow(wf)}
              onRun={(wf) => void handleRunWorkflow(wf)}
              onDuplicate={(wf) => void handleDuplicateWorkflow(wf)}
              onDelete={(wf) => void handleDeleteWorkflow(wf)}
              onToggleStatus={(wf) => void handleToggleWorkflowStatus(wf)}
            />
          )}

          {section === 'monitoring' && (
            <MonitoringView
              executions={executions}
              selectedExecutionId={selectedExecutionId}
              userRole={user.role}
              wsConnected={wsConnected}
              onSelectExecution={setSelectedExecutionId}
              onRefresh={() => void loadWorkspaceData()}
              onRetry={(id) => void handleRetryExecution(id)}
              onNotify={notify}
            />
          )}

          {section === 'integrations' && (
            <IntegrationsView
              integrations={integrations}
              userRole={user.role}
              onChanged={() => void loadWorkspaceData()}
              onNotify={notify}
            />
          )}

          {section === 'settings' && (
            <SettingsView
              user={user}
              organization={org}
              workflows={workflows}
              onUserUpdated={setUser}
              onOrgUpdated={setOrg}
              onNotify={notify}
            />
          )}
        </main>
      </div>

      {/* Full-screen Visual Workflow Builder */}
      {editingWorkflow && (
        <WorkflowEditor
          workflow={editingWorkflow}
          userRole={user.role}
          activeExecution={activeExecution}
          onBack={() => {
            setEditingWorkflow(null);
            void loadWorkspaceData();
          }}
          onSaved={(updated) => {
            setEditingWorkflow(updated);
            setWorkflows((prev) =>
              prev.some((w) => w.id === updated.id)
                ? prev.map((w) => (w.id === updated.id ? updated : w))
                : [updated, ...prev]
            );
          }}
          onOpenAi={() => setAiOpen(true)}
          onNotify={notify}
          onExecutionStarted={(exec) => {
            setActiveExecution(exec);
            setExecutions((prev) => [exec, ...prev.filter((e) => e.id !== exec.id)]);
          }}
        />
      )}

      <AiAssistantModal
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        onApplyDraft={handleApplyAiDraft}
      />

      <ToastStack
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
}
