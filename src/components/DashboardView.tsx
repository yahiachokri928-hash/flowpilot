import {
  ArrowRight,
  Plus,
  RefreshCw,
  Wand2,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DashboardMetrics, WorkflowExecution } from '../../shared/types.ts';
import { executionStatusMeta, formatDuration, formatRelativeTime } from '../lib/format.ts';

export function DashboardView({
  metrics,
  loading,
  onRefresh,
  onCreateWorkflow,
  onOpenAiAssistant,
  onOpenExecution,
  onNavigateWorkflows,
}: {
  metrics: DashboardMetrics | null;
  loading: boolean;
  onRefresh: () => void;
  onCreateWorkflow: () => void;
  onOpenAiAssistant: () => void;
  onOpenExecution: (exec: WorkflowExecution) => void;
  onNavigateWorkflows: () => void;
}) {
  if (loading && !metrics) {
    return (
      <div className="space-y-6 animate-pulse">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 bg-white border border-slate-200 rounded-lg" />
          ))}
        </div>
        <div className="grid lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 h-80 bg-white border border-slate-200 rounded-lg" />
          <div className="h-80 bg-white border border-slate-200 rounded-lg" />
        </div>
      </div>
    );
  }

  if (!metrics) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-12 text-center">
        <p className="text-sm text-slate-600 mb-4">Unable to load dashboard metrics right now.</p>
        <button
          type="button"
          onClick={onRefresh}
          className="px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded-lg hover:bg-[#1E293B]"
        >
          Retry
        </button>
      </div>
    );
  }

  const kpis = [
    {
      label: 'Active Workflows',
      value: `${metrics.activeWorkflows}`,
      sub: `${metrics.totalWorkflows} total in workspace`,
    },
    {
      label: 'Total Executions',
      value: `${metrics.totalExecutions}`,
      sub: metrics.runningExecutions > 0 ? `${metrics.runningExecutions} running now` : 'Queue idle',
    },
    {
      label: 'Success Rate',
      value: `${metrics.successRate}%`,
      sub: `${metrics.failedExecutions} failed runs recorded`,
      tone: metrics.successRate < 85 ? 'text-[#B91C1C]' : 'text-[#0F172A]',
    },
    {
      label: 'Avg. Run Duration',
      value: formatDuration(metrics.avgDurationMs),
      sub: 'Across completed & failed runs',
    },
  ];

  return (
    <div className="space-y-6">
      {/* Page title row */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">Overview</h1>
          <p className="text-sm text-slate-500 mt-1">
            Monitor workflow health, recent executions, and automation reliability.
          </p>
        </div>
        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onRefresh}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={onOpenAiAssistant}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-[#1D4ED8] bg-white border border-[#BFDBFE] rounded-lg hover:bg-[#EFF6FF] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Wand2 className="w-3.5 h-3.5" />
            <span>Draft with AI</span>
          </button>
          <button
            type="button"
            onClick={onCreateWorkflow}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0F172A] rounded-lg hover:bg-[#1E293B] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Workflow</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 bg-white border border-slate-200 rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
        {kpis.map((item) => (
          <div key={item.label} className="p-5 flex flex-col justify-between">
            <span className="text-xs font-medium text-slate-500">{item.label}</span>
            <span
              className={`mt-2 text-2xl font-semibold tracking-tight tabular-nums font-display ${
                item.tone || 'text-[#0F172A]'
              }`}
            >
              {item.value}
            </span>
            <span className="mt-1.5 text-xs text-slate-500">{item.sub}</span>
          </div>
        ))}
      </div>

      {/* Main charts + activity row */}
      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex items-center justify-between mb-5">
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A]">Execution Volume (7 Days)</h2>
              <p className="text-xs text-slate-500 mt-0.5">Completed vs. failed workflow runs</p>
            </div>
            <div className="flex items-center gap-4 text-xs text-slate-600">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-[#1D4ED8] inline-block" />
                Completed
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-0.5 bg-[#DC2626] inline-block" />
                Failed
              </span>
            </div>
          </div>

          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={metrics.timeseries} margin={{ top: 6, right: 8, left: -20, bottom: 0 }}>
                <defs>
                  <linearGradient id="fpCompletedFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#1D4ED8" stopOpacity={0.14} />
                    <stop offset="95%" stopColor="#1D4ED8" stopOpacity={0.01} />
                  </linearGradient>
                  <linearGradient id="fpFailedFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#DC2626" stopOpacity={0.12} />
                    <stop offset="95%" stopColor="#DC2626" stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#F1F5F9" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="date"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={{ stroke: '#E2E8F0' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: 8,
                    border: '1px solid #E2E8F0',
                    boxShadow: '0 2px 8px rgba(15,23,42,0.06)',
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="completed"
                  name="Completed"
                  stroke="#1D4ED8"
                  strokeWidth={2}
                  fill="url(#fpCompletedFill)"
                />
                <Area
                  type="monotone"
                  dataKey="failed"
                  name="Failed"
                  stroke="#DC2626"
                  strokeWidth={2}
                  fill="url(#fpFailedFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Activity Feed */}
        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-[#0F172A]">Activity Feed</h2>
            <span className="text-xs text-slate-400">Latest</span>
          </div>
          {metrics.activityFeed.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">No recent activity yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 overflow-y-auto max-h-64 pr-1 flow-scrollbar">
              {metrics.activityFeed.slice(0, 8).map((act) => (
                <li key={act.id} className="py-2.5 first:pt-0 last:pb-0">
                  <p className="text-xs text-slate-700 leading-relaxed">
                    <span className="font-medium text-[#0F172A]">{act.actor}</span>{' '}
                    {act.action}{' '}
                    <span className="font-medium text-[#0F172A]">{act.target}</span>
                  </p>
                  <p className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                    {formatRelativeTime(act.createdAt)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Bottom row: recent executions table + node latency & top errors */}
      <div className="grid lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
            <h2 className="text-sm font-semibold text-[#0F172A]">Recent Executions</h2>
            <button
              type="button"
              onClick={onNavigateWorkflows}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
            >
              <span>Manage workflows</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
          {metrics.recentExecutions.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              No executions yet. Run any workflow to see live traces here.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-100 text-[11px] font-medium text-slate-500">
                    <th className="py-2.5 px-5">Workflow</th>
                    <th className="py-2.5 px-3">Trigger</th>
                    <th className="py-2.5 px-3">Status</th>
                    <th className="py-2.5 px-3 text-right">Duration</th>
                    <th className="py-2.5 px-5 text-right">Started</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {metrics.recentExecutions.map((exec) => {
                    const meta = executionStatusMeta(exec.status);
                    return (
                      <tr
                        key={exec.id}
                        onClick={() => onOpenExecution(exec)}
                        className="hover:bg-slate-50 cursor-pointer transition-colors"
                      >
                        <td className="py-3 px-5">
                          <div className="font-medium text-[#0F172A]">{exec.workflowName}</div>
                          <div className="text-[11px] text-slate-400 font-mono">
                            {exec.id} · v{exec.workflowVersion}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-600 capitalize">{exec.triggerType}</td>
                        <td className={`py-3 px-3 font-medium ${meta.textClass}`}>{meta.label}</td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-600">
                          {formatDuration(exec.durationMs)}
                        </td>
                        <td className="py-3 px-5 text-right tabular-nums text-slate-500">
                          {formatRelativeTime(exec.startedAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="space-y-6">
          {/* Node latency */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#0F172A]">Node Latency</h2>
            <p className="text-xs text-slate-500 mt-0.5 mb-4">Average execution time (ms)</p>
            {metrics.nodePerformance.length === 0 ? (
              <p className="text-xs text-slate-500 py-6 text-center">No node metrics yet.</p>
            ) : (
              <div className="h-40 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart
                    data={metrics.nodePerformance.slice(0, 5)}
                    layout="vertical"
                    margin={{ top: 0, right: 12, left: 0, bottom: 0 }}
                  >
                    <XAxis type="number" hide />
                    <YAxis
                      type="category"
                      dataKey="nodeType"
                      width={86}
                      tick={{ fontSize: 11, fill: '#475569' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      formatter={(val: unknown) => [`${val}ms`, 'Avg duration']}
                      contentStyle={{
                        borderRadius: 8,
                        border: '1px solid #E2E8F0',
                        fontSize: 12,
                      }}
                    />
                    <Bar dataKey="avgDurationMs" fill="#0F172A" radius={[0, 4, 4, 0]} barSize={14} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>

          {/* Top errors */}
          <div className="bg-white border border-slate-200 rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#0F172A] mb-3">Recent Failure Reasons</h2>
            {metrics.topErrors.length === 0 ? (
              <p className="text-xs text-[#15803D]">No workflow failures recorded.</p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {metrics.topErrors.slice(0, 3).map((err, i) => (
                  <li key={`${err.workflowName}-${i}`} className="py-2.5 first:pt-0 last:pb-0">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-[#0F172A] truncate">{err.workflowName}</span>
                      <span className="text-[#B91C1C] font-mono tabular-nums shrink-0">{err.count}×</span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">{err.message}</p>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
