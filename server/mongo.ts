import { MongoClient, type Db, type Collection, type Document } from 'mongodb';
import type {
  ActivityEvent,
  ApiKeyRecord,
  EmailOutboxEntry,
  IntegrationRecord,
  OrgDataDocument,
  Organization,
  PasswordResetToken,
  RefreshSessionRecord,
  UserRecord,
  Workflow,
  WorkflowExecution,
} from '../shared/types.ts';
import type { DatabaseSchema } from './storage.ts';
import { logger } from './logger.ts';

export const COLLECTION_NAMES = [
  'organizations',
  'users',
  'passwordResets',
  'refreshSessions',
  'workflows',
  'executions',
  'integrations',
  'apiKeys',
  'documents',
  'outbox',
  'activities',
] as const;

export type CollectionName = (typeof COLLECTION_NAMES)[number];

interface IdDocument extends Document {
  id: string;
  expiresAtDate?: Date;
}

class MongoAdapter {
  private client: MongoClient | null = null;
  private database: Db | null = null;
  private connected = false;
  private syncTimer: NodeJS.Timeout | null = null;
  private syncInFlight: Promise<void> | null = null;
  private lastSnapshot = new Map<CollectionName, Map<string, string>>();

  public isConnected(): boolean {
    return this.connected && Boolean(this.database);
  }

  public async connect(uri: string, dbName: string): Promise<void> {
    if (this.connected && this.database) return;

    this.client = new MongoClient(uri, {
      maxPoolSize: 20,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 8000,
      connectTimeoutMS: 8000,
    });

    await this.client.connect();
    this.database = this.client.db(dbName);
    await this.database.command({ ping: 1 });
    await this.ensureIndexes();
    this.connected = true;

    logger.info('MongoDB connected and indexes verified', { dbName });
  }

  public async ping(): Promise<boolean> {
    if (!this.database) return false;
    try {
      await this.database.command({ ping: 1 });
      return true;
    } catch (err) {
      logger.error('MongoDB ping failed', { error: String(err) });
      return false;
    }
  }

  private col<T extends IdDocument>(name: CollectionName): Collection<T> {
    if (!this.database) {
      throw new Error('MongoDB is not connected');
    }
    return this.database.collection<T>(name);
  }

  public async ensureIndexes(): Promise<void> {
    if (!this.database) throw new Error('MongoDB is not connected');

    await Promise.all([
      this.col('organizations').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { slug: 1 }, unique: true },
      ]),
      this.col('users').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { email: 1 }, unique: true },
        { key: { orgId: 1, role: 1 } },
      ]),
      this.col('passwordResets').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { tokenHash: 1 }, unique: true },
        { key: { expiresAtDate: 1 }, expireAfterSeconds: 0 },
      ]),
      this.col('refreshSessions').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { tokenHash: 1 }, unique: true },
        { key: { userId: 1, revokedAt: 1 } },
        { key: { expiresAtDate: 1 }, expireAfterSeconds: 0 },
      ]),
      this.col('workflows').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { orgId: 1, status: 1, updatedAt: -1 } },
        { key: { orgId: 1, eventTopic: 1 } },
        { key: { status: 1, scheduleEnabled: 1 } },
      ]),
      this.col('executions').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { orgId: 1, startedAt: -1 } },
        { key: { orgId: 1, workflowId: 1, startedAt: -1 } },
        { key: { orgId: 1, status: 1 } },
      ]),
      this.col('integrations').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { orgId: 1, provider: 1 } },
      ]),
      this.col('apiKeys').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { keyHash: 1 }, unique: true },
        { key: { orgId: 1, revokedAt: 1 } },
      ]),
      this.col('documents').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { orgId: 1, collection: 1, createdAt: -1 } },
      ]),
      this.col('outbox').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { orgId: 1, sentAt: -1 } },
        { key: { orgId: 1, deliveryStatus: 1 } },
      ]),
      this.col('activities').createIndexes([
        { key: { id: 1 }, unique: true },
        { key: { orgId: 1, createdAt: -1 } },
      ]),
    ]);
  }

  private stripMongoMeta<T>(doc: Document): T {
    const copy: Record<string, unknown> = { ...doc };
    delete copy._id;
    delete copy.expiresAtDate;
    return copy as T;
  }

  private prepareForMongo(name: CollectionName, item: IdDocument): IdDocument {
    const doc: IdDocument = { ...item };
    if ((name === 'passwordResets' || name === 'refreshSessions') && typeof item.expiresAt === 'string') {
      const parsed = new Date(item.expiresAt);
      if (!Number.isNaN(parsed.getTime())) {
        doc.expiresAtDate = parsed;
      }
    }
    return doc;
  }

  public async hydrateAll(): Promise<DatabaseSchema> {
    if (!this.database) throw new Error('MongoDB is not connected');

    const [
      organizations,
      users,
      passwordResets,
      refreshSessions,
      workflows,
      executions,
      integrations,
      apiKeys,
      documents,
      outbox,
      activities,
    ] = await Promise.all([
      this.col('organizations').find({}).toArray(),
      this.col('users').find({}).toArray(),
      this.col('passwordResets').find({}).toArray(),
      this.col('refreshSessions').find({}).toArray(),
      this.col('workflows').find({}).sort({ updatedAt: -1 }).toArray(),
      this.col('executions').find({}).sort({ startedAt: -1 }).limit(1000).toArray(),
      this.col('integrations').find({}).toArray(),
      this.col('apiKeys').find({}).toArray(),
      this.col('documents').find({}).sort({ createdAt: -1 }).toArray(),
      this.col('outbox').find({}).sort({ sentAt: -1 }).limit(500).toArray(),
      this.col('activities').find({}).sort({ createdAt: -1 }).limit(1000).toArray(),
    ]);

    const schema: DatabaseSchema = {
      organizations: organizations.map((d) => this.stripMongoMeta<Organization>(d)),
      users: users.map((d) => this.stripMongoMeta<UserRecord>(d)),
      passwordResets: passwordResets.map((d) => this.stripMongoMeta<PasswordResetToken>(d)),
      refreshSessions: refreshSessions.map((d) => this.stripMongoMeta<RefreshSessionRecord>(d)),
      workflows: workflows.map((d) => this.stripMongoMeta<Workflow>(d)),
      executions: executions.map((d) => this.stripMongoMeta<WorkflowExecution>(d)),
      integrations: integrations.map((d) => this.stripMongoMeta<IntegrationRecord>(d)),
      apiKeys: apiKeys.map((d) => this.stripMongoMeta<ApiKeyRecord>(d)),
      documents: documents.map((d) => this.stripMongoMeta<OrgDataDocument>(d)),
      outbox: outbox.map((d) => this.stripMongoMeta<EmailOutboxEntry>(d)),
      activities: activities.map((d) => this.stripMongoMeta<ActivityEvent>(d)),
    };

    // Baseline diff snapshot so the first save only writes actual changes
    this.lastSnapshot.clear();
    for (const name of COLLECTION_NAMES) {
      const map = new Map<string, string>();
      const rows = schema[name] as unknown as IdDocument[];
      for (const row of rows) {
        if (row && typeof row.id === 'string') {
          map.set(row.id, JSON.stringify(row));
        }
      }
      this.lastSnapshot.set(name, map);
    }

    return schema;
  }

  public scheduleSync(getState: () => DatabaseSchema): void {
    if (!this.connected || this.syncTimer) return;
    this.syncTimer = setTimeout(() => {
      this.syncTimer = null;
      void this.syncNow(getState());
    }, 80);
    this.syncTimer.unref?.();
  }

  public async syncNow(schema: DatabaseSchema): Promise<void> {
    if (!this.connected || !this.database) return;

    if (this.syncInFlight) {
      await this.syncInFlight;
    }

    const work = async () => {
      for (const name of COLLECTION_NAMES) {
        const items = (schema[name] as unknown as IdDocument[]) || [];
        const prevMap = this.lastSnapshot.get(name) || new Map<string, string>();
        const nextMap = new Map<string, string>();
        const ops: Array<Record<string, unknown>> = [];

        for (const item of items) {
          if (!item || typeof item.id !== 'string') continue;
          const serialized = JSON.stringify(item);
          nextMap.set(item.id, serialized);
          if (prevMap.get(item.id) !== serialized) {
            ops.push({
              replaceOne: {
                filter: { id: item.id },
                replacement: this.prepareForMongo(name, item),
                upsert: true,
              },
            });
          }
        }

        for (const oldId of prevMap.keys()) {
          if (!nextMap.has(oldId)) {
            ops.push({
              deleteOne: { filter: { id: oldId } },
            });
          }
        }

        if (ops.length > 0) {
          // MongoDB bulkWrite handles batch upserts and deletes atomically per document
          await this.col(name).bulkWrite(ops as never[], { ordered: false });
        }
        this.lastSnapshot.set(name, nextMap);
      }
    };

    this.syncInFlight = work()
      .catch((err) => {
        logger.error('MongoDB sync failed', { error: String(err) });
      })
      .finally(() => {
        this.syncInFlight = null;
      });

    await this.syncInFlight;
  }

  /** Tenant-isolated direct read helper for MongoDB-backed verification and worker tasks. */
  public async findByOrg<T extends IdDocument>(name: CollectionName, orgId: string): Promise<T[]> {
    const docs = await this.col<T>(name).find({ orgId } as never).toArray();
    return docs.map((d) => this.stripMongoMeta<T>(d));
  }

  public async close(): Promise<void> {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (this.syncInFlight) {
      await this.syncInFlight;
    }
    if (this.client) {
      await this.client.close();
      this.client = null;
    }
    this.database = null;
    this.connected = false;
  }
}

export const mongoAdapter = new MongoAdapter();
