import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import type {
  EmailOutboxEntry,
  OrgDataDocument,
  UserRole,
  WorkflowExecution,
} from '../../shared/types.ts';
import { apiFetch, ApiError } from '../lib/api.ts';
import { executionStatusMeta, formatDateTime, formatDuration, formatRelativeTime } from '../lib/format.ts';

export function MonitoringView({
  executions,
  selectedExecutionId,
  userRole,
  wsConnected,
  onSelectExecution,
  onRefresh,
  onRetry,
  onNotify,
}: {
  executions: WorkflowExecution[];
  selectedExecutionId: string | null;
  userRole: UserRole;
  wsConnected: boolean;
  onSelectExecution: (id: string) => void;
  onRefresh: () => void;
  onRetry: (execId: string) => void;
  onNotify: (kind: 'success' | 'error' | 'info', text: string) => void;
}) {
  const [subTab, setSubTab] = useState<'runs' | 'database' | 'outbox'>('runs');
  const [statusFilter, setStatusFilter] = useState<'all' | 'completed' | 'failed' | 'running'>('all');
  const [documents, setDocuments] = useState<OrgDataDocument[]>([]);
  const [outbox, setOutbox] = useState<EmailOutboxEntry[]>([]);
  const [smtpMode, setSmtpMode] = useState<'smtp_live' | 'sandbox_outbox'>('sandbox_outbox');
  const [retryingMailId, setRetryingMailId] = useState<string | null>(null);
  const canEdit = userRole === 'admin' || userRole === 'editor';

  const loadStores = async () => {
    try {
      const [docRes, mailRes] = await Promise.all([
        apiFetch<{ documents: OrgDataDocument[] }>('/api/documents'),
        apiFetch<{ outbox: EmailOutboxEntry[]; smtpMode?: 'smtp_live' | 'sandbox_outbox' }>('/api/outbox'),
      ]);
      setDocuments(docRes.documents);
      setOutbox(mailRes.outbox);
      if (mailRes.smtpMode) setSmtpMode(mailRes.smtpMode);
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Unable to load workspace records.');
    }
  };

  useEffect(() => {
    if (subTab === 'database' || subTab === 'outbox') {
      void loadStores();
    }
  }, [subTab, executions.length]);

  const filtered = useMemo(() => {
    if (statusFilter === 'all') return executions;
    if (statusFilter === 'failed') return executions.filter((e) => e.status === 'failed' || e.status === 'timed_out');
    if (statusFilter === 'running') return executions.filter((e) => e.status === 'running' || e.status === 'queued');
    return executions.filter((e) => e.status === statusFilter);
  }, [executions, statusFilter]);

  const selected = useMemo(
    () => executions.find((e) => e.id === selectedExecutionId) ?? filtered[0] ?? null,
    [executions, selectedExecutionId, filtered]
  );

  const handleDeleteDoc = async (docId: string) => {
    try {
      await apiFetch(`/api/documents/${docId}`, { method: 'DELETE' });
      setDocuments((prev) => prev.filter((d) => d.id !== docId));
      onNotify('success', 'Record deleted.');
    } catch (err) {
      onNotify('error', err instanceof ApiError ? err.message : 'Failed to delete record.');
    }
  };

  const handleRetryEmail = async (mailId: string) => {
    setRetryingMailId(mailId);
    try {
      const res = await apiFetch<{ ok: boolean; entry: EmailOutboxEntry }>(`/api/outbox/${mailId}/retry`, {
        method: 'POST',
      });
      setOutbox((prev) => prev.map((m) => (m.id === mailId ? res.entry : m)));
      onNotify('success', `Email retry succeeded (${res.entry.deliveryMode === 'smtp_live' ? 'SMTP' : 'Sandbox'}).`);
    } catch (err) {
      await loadStores();
      onNotify('error', err instanceof ApiError ? err.message : 'Email retry failed.');
    } finally {
      setRetryingMailId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">Monitoring</h1>
          <p className="text-sm text-slate-500 mt-1">
            Inspect execution traces, step logs, workspace database writes, and email outbox deliveries.
            {wsConnected && <span className="text-[#15803D]"> · Live stream connected</span>}
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            onRefresh();
            if (subTab !== 'runs') void loadStores();
          }}
          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer self-start"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {/* Sub-navigation */}
      <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
        {(
          [
            { id: 'runs', label: 'Execution Runs' },
            { id: 'database', label: 'Database Records' },
            { id: 'outbox', label: 'Email Outbox' },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSubTab(tab.id)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
              subTab === tab.id ? 'bg-white text-[#0F172A] shadow-xs' : 'text-slate-600 hover:text-[#0F172A]'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {subTab === 'runs' && (
        <div className="grid lg:grid-cols-12 gap-6 items-start">
          {/* Left run list */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[#0F172A]">History ({filtered.length})</span>
              <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
                {(['all', 'completed', 'failed', 'running'] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setStatusFilter(s)}
                    className={`px-2 py-1 text-[11px] font-medium rounded capitalize cursor-pointer ${
                      statusFilter === s ? 'bg-white text-[#0F172A] shadow-xs' : 'text-slate-500 hover:text-[#0F172A]'
                    }`}
                  >
                    {s}
                  </button>
                ))}
              </div>
            </div>

            {filtered.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">No executions match this filter.</div>
            ) : (
              <ul className="divide-y divide-slate-100 max-h-[600px] overflow-y-auto flow-scrollbar">
                {filtered.map((exec) => {
                  const meta = executionStatusMeta(exec.status);
                  const active = selected?.id === exec.id;
                  return (
                    <li key={exec.id}>
                      <button
                        type="button"
                        onClick={() => onSelectExecution(exec.id)}
                        className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                          active ? 'bg-[#EFF6FF]/70' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#0F172A] truncate">
                            {exec.workflowName}
                          </span>
                          <span className={`text-[11px] font-medium shrink-0 ${meta.textClass}`}>
                            {meta.label}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2 mt-1 text-[11px] text-slate-500 tabular-nums">
                          <span className="font-mono truncate">{exec.id}</span>
                          <span className="shrink-0">
                            {formatDuration(exec.durationMs)} · {formatRelativeTime(exec.startedAt)}
                          </span>
                        </div>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Right trace detail */}
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
            {!selected ? (
              <div className="p-12 text-center text-xs text-slate-500">
                Select an execution from the list to inspect step traces and logs.
              </div>
            ) : (
              <div className="divide-y divide-slate-200">
                <div className="p-5 flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2.5 flex-wrap">
                      <h2 className="text-base font-semibold text-[#0F172A]">{selected.workflowName}</h2>
                      <span className={`text-xs font-medium ${executionStatusMeta(selected.status).textClass}`}>
                        {executionStatusMeta(selected.status).label}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
                      {selected.id} · v{selected.workflowVersion} · {selected.triggerType} ·{' '}
                      {formatDateTime(selected.startedAt)} · {formatDuration(selected.durationMs)}
                    </p>
                  </div>
                  {canEdit && (
                    <button
                      type="button"
                      onClick={() => onRetry(selected.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-slate-300 rounded-md hover:bg-slate-50 cursor-pointer shrink-0"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Replay Run</span>
                    </button>
                  )}
                </div>

                {selected.errorMessage && (
                  <div className="px-5 py-3 bg-[#FEF2F2] text-xs text-[#991B1B]">
                    <span className="font-semibold">Error: </span>
                    {selected.errorMessage}
                  </div>
                )}

                {/* Trigger Payload */}
                <div className="px-5 py-3.5 bg-slate-50/60">
                  <details>
                    <summary className="text-xs font-medium text-slate-600 cursor-pointer hover:text-[#0F172A]">
                      Trigger Payload
                    </summary>
                    <pre className="mt-2 whitespace-pre-wrap break-all text-[11px] font-mono text-slate-700 bg-white border border-slate-200 rounded p-2.5 max-h-36 overflow-y-auto">
                      {JSON.stringify(selected.inputPayload, null, 2)}
                    </pre>
                  </details>
                </div>

                {/* Node traces */}
                <div className="p-5 space-y-3">
                  <h3 className="text-xs font-semibold text-[#0F172A]">
                    Step Waterfall ({selected.nodeTraces.length} nodes)
                  </h3>
                  <div className="space-y-2">
                    {selected.nodeTraces.map((tr) => {
                      const tm = executionStatusMeta(tr.status);
                      return (
                        <details
                          key={tr.nodeId}
                          open={tr.status === 'failed'}
                          className="border border-slate-200 rounded-lg overflow-hidden group"
                        >
                          <summary className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-slate-50 list-none">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-medium text-[#0F172A] truncate">{tr.nodeLabel}</span>
                              <span className="font-mono text-[11px] text-slate-400">{tr.nodeType}</span>
                            </div>
                            <div className="flex items-center gap-3 shrink-0 tabular-nums">
                              {tr.attempt > 1 && (
                                <span className="text-[11px] text-[#B45309]">Attempt {tr.attempt}</span>
                              )}
                              <span className="font-mono text-[11px] text-slate-500">
                                {formatDuration(tr.durationMs)}
                              </span>
                              <span className={`font-medium ${tm.textClass}`}>{tm.label}</span>
                            </div>
                          </summary>
                          <div className="px-3.5 py-3 border-t border-slate-100 bg-slate-50 space-y-2 text-[11px] font-mono">
                            {tr.error && <div className="text-[#B91C1C]">Error: {tr.error}</div>}
                            {tr.output !== undefined && (
                              <div>
                                <div className="text-slate-400 mb-1">Output</div>
                                <pre className="whitespace-pre-wrap break-all text-slate-700 bg-white border border-slate-200 rounded p-2 max-h-40 overflow-y-auto">
                                  {JSON.stringify(tr.output, null, 2)}
                                </pre>
                              </div>
                            )}
                          </div>
                        </details>
                      );
                    })}
                  </div>
                </div>

                {/* Structured Logs */}
                <div className="p-5 space-y-2.5">
                  <h3 className="text-xs font-semibold text-[#0F172A]">Structured Logs</h3>
                  <div className="bg-[#F8FAFC] border border-slate-200 rounded-lg p-3 font-mono text-[11px] space-y-1.5 max-h-56 overflow-y-auto flow-scrollbar">
                    {selected.logs.length === 0 ? (
                      <span className="text-slate-400">No logs recorded for this execution.</span>
                    ) : (
                      selected.logs.map((entry) => (
                        <div key={entry.id} className="flex items-start gap-2.5">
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
                          <span className="text-[#0F172A] break-words">{entry.message}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'database' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-[#0F172A]">Workspace Collection Records</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Documents persisted by Database Operation workflow nodes.
            </p>
          </div>
          {documents.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No records stored yet. Run a workflow with a Database Operation node to populate collections.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-5">Collection</th>
                    <th className="py-2.5 px-3">Record Data</th>
                    <th className="py-2.5 px-3">Created</th>
                    <th className="py-2.5 px-5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {documents.map((doc) => (
                    <tr key={doc.id}>
                      <td className="py-3 px-5 font-mono text-[#0F172A] align-top">{doc.collection}</td>
                      <td className="py-3 px-3 font-mono text-[11px] text-slate-600 max-w-md break-all">
                        {JSON.stringify(doc.data)}
                      </td>
                      <td className="py-3 px-3 text-slate-500 tabular-nums align-top whitespace-nowrap">
                        {formatRelativeTime(doc.createdAt)}
                      </td>
                      <td className="py-3 px-5 text-right align-top">
                        {canEdit && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteDoc(doc.id)}
                            className="p-1 text-slate-400 hover:text-[#DC2626] cursor-pointer"
                            aria-label="Delete record"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'outbox' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">Email Outbox</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {smtpMode === 'smtp_live'
                  ? 'Live SMTP transport configured. Delivery status, message IDs, and retry history appear below.'
                  : 'No SMTP_HOST configured — messages are safely captured in sandbox outbox mode for inspection.'}
              </p>
            </div>
            <span className="text-[11px] font-mono text-slate-600 shrink-0">
              Mode: {smtpMode === 'smtp_live' ? 'SMTP Live' : 'Sandbox Outbox'}
            </span>
          </div>
          {outbox.length === 0 ? (
            <div className="p-10 text-center text-xs text-slate-500">
              No outbound emails logged yet. Trigger a workflow with an Email node to inspect rendered messages here.
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {outbox.map((mail) => {
                const statusColor =
                  mail.deliveryStatus === 'sent'
                    ? 'text-[#15803D]'
                    : mail.deliveryStatus === 'failed'
                    ? 'text-[#B91C1C]'
                    : 'text-[#B45309]';
                return (
                  <li key={mail.id} className="px-5 py-4 space-y-1.5">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2.5 flex-wrap min-w-0">
                        <span className="font-semibold text-[#0F172A]">{mail.subject}</span>
                        <span className={`font-medium capitalize ${statusColor}`}>{mail.deliveryStatus}</span>
                        <span className="text-[11px] font-mono text-slate-400">
                          {mail.deliveryMode === 'smtp_live' ? 'smtp' : 'sandbox'} · {mail.attempts} attempt{mail.attempts === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-slate-400 tabular-nums">{formatRelativeTime(mail.sentAt)}</span>
                        {canEdit && (
                          <button
                            type="button"
                            disabled={retryingMailId === mail.id}
                            onClick={() => void handleRetryEmail(mail.id)}
                            className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D4ED8] hover:underline disabled:opacity-50 cursor-pointer"
                          >
                            <RotateCcw className={`w-3 h-3 ${retryingMailId === mail.id ? 'animate-spin' : ''}`} />
                            <span>{retryingMailId === mail.id ? 'Retrying…' : 'Retry Delivery'}</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-slate-500 flex flex-wrap gap-x-4 gap-y-0.5">
                      <span>To: {mail.to}</span>
                      {mail.messageId && <span>ID: {mail.messageId}</span>}
                    </div>
                    {mail.lastError && (
                      <div className="text-[11px] font-mono text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded px-2.5 py-1.5">
                        {mail.lastError}
                      </div>
                    )}
                    <p className="text-xs text-slate-600 pt-0.5">{mail.body}</p>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
