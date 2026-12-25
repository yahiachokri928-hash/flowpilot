import type { ExecutionStatus, NodeExecutionStatus, WorkflowStatus } from '../../shared/types.ts';

export function formatRelativeTime(iso?: string): string {
  if (!iso) return 'Never';
  const diffMs = Date.now() - new Date(iso).getTime();
  const secs = Math.floor(diffMs / 1000);
  if (secs < 10) return 'Just now';
  if (secs < 60) return `${secs}s ago`;
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatDuration(ms?: number): string {
  if (ms === undefined || ms === null) return '—';
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function executionStatusMeta(status: ExecutionStatus | NodeExecutionStatus): {
  label: string;
  textClass: string;
  borderClass: string;
} {
  switch (status) {
    case 'completed':
      return { label: 'Completed', textClass: 'text-[#15803D]', borderClass: 'border-[#BBF7D0]' };
    case 'running':
      return { label: 'Running', textClass: 'text-[#1D4ED8]', borderClass: 'border-[#BFDBFE]' };
    case 'retrying':
      return { label: 'Retrying', textClass: 'text-[#B45309]', borderClass: 'border-[#FDE68A]' };
    case 'queued':
      return { label: 'Queued', textClass: 'text-[#475569]', borderClass: 'border-[#CBD5E1]' };
    case 'failed':
      return { label: 'Failed', textClass: 'text-[#B91C1C]', borderClass: 'border-[#FECACA]' };
    case 'timed_out':
      return { label: 'Timed out', textClass: 'text-[#B91C1C]', borderClass: 'border-[#FECACA]' };
    case 'cancelled':
      return { label: 'Cancelled', textClass: 'text-[#64748B]', borderClass: 'border-[#E2E8F0]' };
    case 'skipped':
      return { label: 'Skipped', textClass: 'text-[#94A3B8]', borderClass: 'border-[#E2E8F0]' };
    default:
      return { label: 'Pending', textClass: 'text-[#64748B]', borderClass: 'border-[#E2E8F0]' };
  }
}

export function workflowStatusMeta(status: WorkflowStatus): { label: string; textClass: string } {
  switch (status) {
    case 'active':
      return { label: 'Active', textClass: 'text-[#15803D]' };
    case 'paused':
      return { label: 'Paused', textClass: 'text-[#B45309]' };
    case 'archived':
      return { label: 'Archived', textClass: 'text-[#64748B]' };
    default:
      return { label: 'Draft', textClass: 'text-[#475569]' };
  }
}
