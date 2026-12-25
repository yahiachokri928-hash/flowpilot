import cron, { type ScheduledTask } from 'node-cron';
import type { Workflow } from '../shared/types.ts';
import { logger } from './logger.ts';
import { executionQueue } from './queue.ts';
import { db } from './storage.ts';

export function isValidCronExpression(expr: string | undefined | null): boolean {
  if (!expr || typeof expr !== 'string') return false;
  const trimmed = expr.trim();
  if (!trimmed) return false;
  return cron.validate(trimmed);
}

class WorkflowScheduler {
  private tasks = new Map<string, { cronExpr: string; task: ScheduledTask }>();
  private timezoneDefault = 'UTC';

  public hydrateSchedulesFromStore(): number {
    this.stopAllSchedules();
    let registered = 0;
    for (const wf of db.state.workflows) {
      if (this.syncWorkflowSchedule(wf)) {
        registered += 1;
      }
    }
    logger.info('Cron scheduler hydrated from database', { activeJobs: registered });
    return registered;
  }

  public syncWorkflowSchedule(workflow: Workflow): boolean {
    const scheduleNode = workflow.nodes.find((n) => n.type === 'schedule');
    const expr = (workflow.scheduleCron || (scheduleNode ? String(scheduleNode.config.cron || '') : '')).trim();
    const shouldRun =
      workflow.status === 'active' &&
      Boolean(workflow.scheduleEnabled || scheduleNode) &&
      isValidCronExpression(expr);

    if (!shouldRun) {
      this.removeWorkflowSchedule(workflow.id);
      return false;
    }

    const existing = this.tasks.get(workflow.id);
    if (existing && existing.cronExpr === expr) {
      return true;
    }

    this.removeWorkflowSchedule(workflow.id);

    const timezone =
      scheduleNode && typeof scheduleNode.config.timezone === 'string' && scheduleNode.config.timezone.trim()
        ? scheduleNode.config.timezone.trim()
        : this.timezoneDefault;

    const task = cron.schedule(
      expr,
      () => {
        const latest = db.state.workflows.find((w) => w.id === workflow.id);
        if (!latest || latest.status !== 'active') {
          this.removeWorkflowSchedule(workflow.id);
          return;
        }
        try {
          logger.info('Cron trigger firing workflow', {
            workflowId: latest.id,
            orgId: latest.orgId,
            cron: expr,
          });
          executionQueue.enqueue(
            latest,
            'schedule',
            {
              source: 'cron_scheduler',
              cron: expr,
              scheduledAt: new Date().toISOString(),
            },
            `Schedule (${expr})`
          );
        } catch (err) {
          logger.error('Failed to enqueue scheduled workflow', {
            workflowId: latest.id,
            error: String(err),
          });
        }
      },
      {
        timezone,
      }
    );

    this.tasks.set(workflow.id, { cronExpr: expr, task });
    logger.info('Workflow schedule registered', { workflowId: workflow.id, cron: expr, timezone });
    return true;
  }

  public removeWorkflowSchedule(workflowId: string): void {
    const existing = this.tasks.get(workflowId);
    if (!existing) return;
    existing.task.stop();
    this.tasks.delete(workflowId);
  }

  public getActiveScheduleCount(): number {
    return this.tasks.size;
  }

  public listActiveSchedules(): Array<{ workflowId: string; cron: string }> {
    return Array.from(this.tasks.entries()).map(([workflowId, entry]) => ({
      workflowId,
      cron: entry.cronExpr,
    }));
  }

  public stopAllSchedules(): void {
    for (const entry of this.tasks.values()) {
      entry.task.stop();
    }
    this.tasks.clear();
  }
}

export const scheduler = new WorkflowScheduler();
