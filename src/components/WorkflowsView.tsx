import { useMemo, useState } from 'react';
import { Copy, Play, Plus, Search, Trash2, Wand2 } from 'lucide-react';
import type { UserRole, Workflow } from '../../shared/types.ts';
import { executionStatusMeta, formatRelativeTime, workflowStatusMeta } from '../lib/format.ts';

export function WorkflowsView({
  workflows,
  userRole,
  loading,
  onCreate,
  onOpenAi,
  onEdit,
  onRun,
  onDuplicate,
  onDelete,
  onToggleStatus,
}: {
  workflows: Workflow[];
  userRole: UserRole;
  loading: boolean;
  onCreate: () => void;
  onOpenAi: () => void;
  onEdit: (wf: Workflow) => void;
  onRun: (wf: Workflow) => void;
  onDuplicate: (wf: Workflow) => void;
  onDelete: (wf: Workflow) => void;
  onToggleStatus: (wf: Workflow) => void;
}) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'paused' | 'draft'>('all');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const canEdit = userRole === 'admin' || userRole === 'editor';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workflows.filter((w) => {
      if (statusFilter !== 'all' && w.status !== statusFilter) return false;
      if (!q) return true;
      return (
        w.name.toLowerCase().includes(q) ||
        w.description.toLowerCase().includes(q) ||
        w.tags.some((t) => t.toLowerCase().includes(q))
      );
    });
  }, [workflows, search, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">Workflows</h1>
          <p className="text-sm text-slate-500 mt-1">
            Build, validate, version, and execute directed automation graphs.
          </p>
        </div>
        {canEdit && (
          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onOpenAi}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1D4ED8] bg-white border border-[#BFDBFE] rounded-lg hover:bg-[#EFF6FF] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Wand2 className="w-3.5 h-3.5" />
              <span>Generate Draft</span>
            </button>
            <button
              type="button"
              onClick={onCreate}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-lg hover:bg-[#1E293B] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Workflow</span>
            </button>
          </div>
        )}
      </div>

      {/* Filters toolbar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative w-full sm:max-w-xs">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search workflows or tags…"
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-200 rounded-lg text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/20 focus:border-[#1D4ED8]"
          />
        </div>

        <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
          {(['all', 'active', 'paused', 'draft'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setStatusFilter(tab)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors cursor-pointer whitespace-nowrap ${
                statusFilter === tab
                  ? 'bg-white text-[#0F172A] shadow-xs'
                  : 'text-slate-600 hover:text-[#0F172A]'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        {loading && workflows.length === 0 ? (
          <div className="p-8 space-y-3 animate-pulse">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-12 bg-slate-100 rounded" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="p-12 text-center">
            <h3 className="text-sm font-semibold text-[#0F172A]">No matching workflows</h3>
            <p className="text-xs text-slate-500 mt-1 mb-4">
              {workflows.length === 0
                ? 'Create your first workflow manually or draft one from plain English.'
                : 'Adjust your search query or status filter to view more workflows.'}
            </p>
            {canEdit && workflows.length === 0 && (
              <button
                type="button"
                onClick={onCreate}
                className="px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-lg hover:bg-[#1E293B]"
              >
                Create First Workflow
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-medium text-slate-500">
                  <th className="py-2.5 px-5">Name</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-3">Structure</th>
                  <th className="py-2.5 px-3">Last Run</th>
                  <th className="py-2.5 px-3">Updated</th>
                  <th className="py-2.5 px-5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filtered.map((wf) => {
                  const st = workflowStatusMeta(wf.status);
                  const lr = wf.lastRunStatus ? executionStatusMeta(wf.lastRunStatus) : null;
                  const triggerNode = wf.nodes.find((n) => n.category === 'trigger');
                  return (
                    <tr key={wf.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3.5 px-5 max-w-sm">
                        <button
                          type="button"
                          onClick={() => onEdit(wf)}
                          className="text-left group cursor-pointer"
                        >
                          <div className="font-semibold text-[#0F172A] group-hover:text-[#1D4ED8] transition-colors">
                            {wf.name}
                          </div>
                          <div className="text-[11px] text-slate-500 truncate max-w-xs mt-0.5">
                            {wf.description || 'No description'}
                          </div>
                        </button>
                      </td>
                      <td className="py-3.5 px-3">
                        {canEdit ? (
                          <button
                            type="button"
                            onClick={() => onToggleStatus(wf)}
                            className={`font-medium hover:underline cursor-pointer ${st.textClass}`}
                            title="Click to toggle active/paused"
                          >
                            {st.label}
                          </button>
                        ) : (
                          <span className={`font-medium ${st.textClass}`}>{st.label}</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-slate-600 tabular-nums whitespace-nowrap">
                        {wf.nodes.length} nodes · {wf.edges.length} edges
                        {triggerNode && (
                          <span className="text-slate-400"> · {triggerNode.type}</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        {lr ? (
                          <span className={lr.textClass}>
                            {lr.label} · {formatRelativeTime(wf.lastRunAt)}
                          </span>
                        ) : (
                          <span className="text-slate-400">Never run</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-slate-500 tabular-nums whitespace-nowrap">
                        v{wf.version} · {formatRelativeTime(wf.updatedAt)}
                      </td>
                      <td className="py-3.5 px-5">
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onEdit(wf)}
                            className="px-2.5 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                          >
                            Open Editor
                          </button>
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                onClick={() => onRun(wf)}
                                className="p-1.5 text-[#1D4ED8] bg-white border border-slate-200 rounded-md hover:bg-[#EFF6FF] cursor-pointer"
                                title="Run workflow now"
                                aria-label={`Run ${wf.name}`}
                              >
                                <Play className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => onDuplicate(wf)}
                                className="p-1.5 text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50 cursor-pointer"
                                title="Duplicate workflow"
                                aria-label={`Duplicate ${wf.name}`}
                              >
                                <Copy className="w-3.5 h-3.5" />
                              </button>
                              {confirmDeleteId === wf.id ? (
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setConfirmDeleteId(null);
                                      onDelete(wf);
                                    }}
                                    className="px-2 py-1 text-[11px] font-medium text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded cursor-pointer whitespace-nowrap"
                                  >
                                    Delete
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="px-2 py-1 text-[11px] font-medium text-slate-600 bg-white border border-slate-200 rounded hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                                  >
                                    Cancel
                                  </button>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteId(wf.id)}
                                  className="p-1.5 text-slate-500 bg-white border border-slate-200 rounded-md hover:text-[#DC2626] hover:border-[#FECACA] cursor-pointer"
                                  title="Delete workflow"
                                  aria-label={`Delete ${wf.name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
