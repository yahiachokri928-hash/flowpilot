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
import type { ValidatedEnv } from './env.ts';
import { logger } from './logger.ts';
import { mongoAdapter } from './mongo.ts';

export interface DatabaseSchema {
  organizations: Organization[];
  users: UserRecord[];
  passwordResets: PasswordResetToken[];
  refreshSessions: RefreshSessionRecord[];
  workflows: Workflow[];
  executions: WorkflowExecution[];
  integrations: IntegrationRecord[];
  apiKeys: ApiKeyRecord[];
  documents: OrgDataDocument[];
  outbox: EmailOutboxEntry[];
  activities: ActivityEvent[];
}

export type StorageMode = 'mongodb';

function emptySchema(): DatabaseSchema {
  return {
    organizations: [],
    users: [],
    passwordResets: [],
    refreshSessions: [],
    workflows: [],
    executions: [],
    integrations: [],
    apiKeys: [],
    documents: [],
    outbox: [],
    activities: [],
  };
}

class StorageRepository {
  private data: DatabaseSchema = emptySchema();
  private loaded = false;
  private mode: StorageMode = 'mongodb';

  public getStorageMode(): StorageMode {
    return this.mode;
  }

  public isMongoActive(): boolean {
    return mongoAdapter.isConnected();
  }

  public async initialize(env: ValidatedEnv): Promise<void> {
    if (!env.MONGODB_URI) {
      throw new Error('MongoDB is required. Configure MONGODB_URI.');
    }
    await mongoAdapter.connect(env.MONGODB_URI, env.MONGODB_DB_NAME);
    this.data = await mongoAdapter.hydrateAll();
    this.loaded = true;
    logger.info('Storage initialized in MongoDB mode', {
      dbName: env.MONGODB_DB_NAME,
      orgs: this.data.organizations.length,
      workflows: this.data.workflows.length,
    });
  }

  public load(): void {
    if (!this.loaded) throw new Error('MongoDB storage is not initialized.');
  }

  public get state(): DatabaseSchema {
    if (!this.loaded) this.load();
    return this.data;
  }

  public save(): void {
    mongoAdapter.scheduleSync(() => this.data);
  }

  public flushSync(): void {
    if (!mongoAdapter.isConnected()) throw new Error('MongoDB storage is unavailable.');
    void mongoAdapter.syncNow(this.data);
  }

  public async flushAsync(): Promise<void> {
    if (!mongoAdapter.isConnected()) throw new Error('MongoDB storage is unavailable.');
    await mongoAdapter.syncNow(this.data);
  }

  public async close(): Promise<void> {
    await this.flushAsync();
    await mongoAdapter.close();
  }

  public async ping(): Promise<boolean> {
    return mongoAdapter.ping();
  }

  public async refreshFromMongo(): Promise<void> {
    if (!mongoAdapter.isConnected()) throw new Error('MongoDB storage is unavailable.');
    this.data = await mongoAdapter.hydrateAll();
  }

  public resetForTests(): void {
    this.data = emptySchema();
    this.loaded = true;
  }

  public trimExecutionsPerOrg(orgId: string, maxKeep = 250): void {
    const orgExecs = this.state.executions
      .filter((e) => e.orgId === orgId)
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    if (orgExecs.length <= maxKeep) return;
    const dropIds = new Set(orgExecs.slice(maxKeep).map((e) => e.id));
    this.state.executions = this.state.executions.filter((e) => !dropIds.has(e.id));
  }

  public trimActivitiesPerOrg(orgId: string, maxKeep = 200): void {
    const orgActs = this.state.activities
      .filter((a) => a.orgId === orgId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    if (orgActs.length <= maxKeep) return;
    const dropIds = new Set(orgActs.slice(maxKeep).map((a) => a.id));
    this.state.activities = this.state.activities.filter((a) => !dropIds.has(a.id));
  }
}

export const db = new StorageRepository();
