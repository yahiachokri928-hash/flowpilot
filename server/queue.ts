import { Queue, Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import type { Workflow, WorkflowExecution } from '../shared/types.ts';
import { createExecutionRecord, runWorkflowExecution } from './engine.ts';
import type { ValidatedEnv } from './env.ts';
import { logger } from './logger.ts';
import { db } from './storage.ts';

export const EXECUTION_QUEUE_NAME = 'flowpilot-executions';

export interface BullJobPayload {
  executionId: string;
  workflowId: string;
  orgId: string;
}

interface LocalQueuedJob {
  execution: WorkflowExecution;
  workflow: Workflow;
}

export async function enqueueAfterPersistence(
  persist: () => Promise<void>,
  enqueue: () => Promise<unknown>
): Promise<void> {
  await persist();
  await enqueue();
}

class ExecutionQueue {
  private mode: 'bullmq' | 'in-process' = 'in-process';
  private queue: LocalQueuedJob[] = [];
  private active = 0;
  private concurrency = 4;

  private redisConn: IORedis | null = null;
  private workerConn: IORedis | null = null;
  private bullQueue: Queue<BullJobPayload> | null = null;
  private bullWorker: Worker<BullJobPayload> | null = null;

  public async initialize(env: ValidatedEnv, startWorker = env.ENABLE_WORKER_IN_APP): Promise<void> {
    this.concurrency = env.QUEUE_CONCURRENCY;

    if (env.isProduction && !env.REDIS_URL) {
      throw new Error('Production startup aborted: REDIS_URL is required for BullMQ execution queue.');
    }

    if (!env.REDIS_URL) {
      this.mode = 'in-process';
      logger.info('Execution queue running in-process (dev/preview mode)', { concurrency: this.concurrency });
      return;
    }

    this.redisConn = new IORedis(env.REDIS_URL, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
    });
    await this.redisConn.connect();
    await this.redisConn.ping();

    this.bullQueue = new Queue<BullJobPayload>(EXECUTION_QUEUE_NAME, {
      connection: this.redisConn,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 1000,
        },
        removeOnComplete: { age: 86_400, count: 1000 },
        removeOnFail: { age: 7 * 86_400, count: 2000 },
      },
    });

    if (startWorker) {
      await this.startBullWorker(env.REDIS_URL);
    }

    this.mode = 'bullmq';
    logger.info('Execution queue initialized with Redis + BullMQ', {
      concurrency: this.concurrency,
      inAppWorker: startWorker,
    });
  }

  public async startBullWorker(redisUrl: string): Promise<void> {
    if (this.bullWorker) return;

    this.workerConn = new IORedis(redisUrl, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
    });

    this.bullWorker = new Worker<BullJobPayload>(
      EXECUTION_QUEUE_NAME,
      async (job: Job<BullJobPayload>) => {
        const { executionId, workflowId, orgId } = job.data;

        if (db.isMongoActive()) {
          await db.refreshFromMongo();
        }

        const execution = db.state.executions.find((e) => e.id === executionId && e.orgId === orgId);
        const workflow = db.state.workflows.find((w) => w.id === workflowId && w.orgId === orgId);

        if (!execution || !workflow) {
          logger.warn('Skipping BullMQ job — execution or workflow missing', {
            jobId: job.id,
            executionId,
            workflowId,
          });
          return;
        }

        await runWorkflowExecution(execution, workflow);
        await db.flushAsync();
      },
      {
        connection: this.workerConn,
        concurrency: this.concurrency,
        lockDuration: 60_000,
        stalledInterval: 30_000,
        maxStalledCount: 2,
      }
    );

    this.bullWorker.on('failed', (job, err) => {
      logger.error('BullMQ job failed', {
        jobId: job?.id,
        executionId: job?.data?.executionId,
        attempt: job?.attemptsMade,
        error: err.message,
      });
    });

    this.bullWorker.on('stalled', (jobId) => {
      logger.warn('BullMQ job stalled and scheduled for recovery', { jobId });
    });

    this.bullWorker.on('completed', (job) => {
      logger.info('BullMQ job completed', {
        jobId: job.id,
        executionId: job.data.executionId,
      });
    });
  }

  public enqueue(
    workflow: Workflow,
    triggerType: WorkflowExecution['triggerType'],
    inputPayload: Record<string, unknown>,
    triggeredBy?: string
  ): WorkflowExecution {
    const execution = createExecutionRecord(workflow, triggerType, inputPayload, triggeredBy);

    if (this.mode === 'bullmq' && this.bullQueue) {
      void enqueueAfterPersistence(
        () => db.flushAsync(),
        () =>
          this.bullQueue!.add(
            'run-workflow',
            {
              executionId: execution.id,
              workflowId: workflow.id,
              orgId: workflow.orgId,
            },
            { jobId: execution.id }
          )
      )
        .catch((err) => {
          logger.error('Failed to enqueue job into BullMQ', {
            executionId: execution.id,
            error: String(err),
          });
          execution.status = 'failed';
          execution.errorMessage = `Queue enqueue failed: ${err instanceof Error ? err.message : String(err)}`;
          execution.finishedAt = new Date().toISOString();
          db.save();
        });
      return execution;
    }

    this.queue.push({ execution, workflow: structuredClone(workflow) });
    this.drain();
    return execution;
  }

  public async getStats() {
    if (this.mode === 'bullmq' && this.bullQueue) {
      const counts = await this.bullQueue.getJobCounts('waiting', 'active', 'delayed', 'failed');
      return {
        mode: this.mode,
        queued: (counts.waiting || 0) + (counts.delayed || 0),
        active: counts.active || 0,
        failed: counts.failed || 0,
        concurrency: this.concurrency,
      };
    }

    return {
      mode: this.mode,
      queued: this.queue.length,
      active: this.active,
      failed: 0,
      concurrency: this.concurrency,
    };
  }

  public async ping(): Promise<boolean> {
    if (this.mode === 'bullmq' && this.redisConn) {
      try {
        const pong = await this.redisConn.ping();
        return pong === 'PONG';
      } catch {
        return false;
      }
    }
    return true;
  }

  public async waitForIdle(timeoutMs = 15_000): Promise<void> {
    const start = Date.now();
    while (this.active > 0 || this.queue.length > 0) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Queue did not become idle within ${timeoutMs}ms`);
      }
      await new Promise((r) => setTimeout(r, 25));
    }
  }

  public async close(): Promise<void> {
    if (this.bullWorker) {
      await this.bullWorker.close();
      this.bullWorker = null;
    }
    if (this.bullQueue) {
      await this.bullQueue.close();
      this.bullQueue = null;
    }
    if (this.workerConn) {
      await this.workerConn.quit();
      this.workerConn = null;
    }
    if (this.redisConn) {
      await this.redisConn.quit();
      this.redisConn = null;
    }
  }

  private drain(): void {
    while (this.active < this.concurrency && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.active += 1;
      void runWorkflowExecution(job.execution, job.workflow)
        .catch((err) => {
          logger.error('Unhandled worker error', {
            executionId: job.execution.id,
            error: String(err),
          });
        })
        .finally(() => {
          this.active -= 1;
          this.drain();
        });
    }
  }
}

export const executionQueue = new ExecutionQueue();
