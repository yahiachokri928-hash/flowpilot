import fs from 'fs';
import path from 'path';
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

export type StorageMode = 'mongodb' | 'json-dev';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.resolve(DATA_DIR, 'flowpilot.store.json');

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
  private mode: StorageMode = 'json-dev';
  private writePending = false;
  private writeTimer: NodeJS.Timeout | null = null;
  private customPathForTests: string | null = null;

  public getStorageMode(): StorageMode {
    return this.mode;
  }

  public isMongoActive(): boolean {
    return this.mode === 'mongodb' && mongoAdapter.isConnected();
  }

  public async initialize(env: ValidatedEnv): Promise<void> {
    if (env.isProduction && !env.MONGODB_URI) {
      throw new Error('Production startup aborted: MONGODB_URI is required; JSON storage fallback is disabled.');
    }

    if (env.MONGODB_URI) {
      // Connect and fail loudly if MongoDB is unreachable — no silent JSON fallback.
      await mongoAdapter.connect(env.MONGODB_URI, env.MONGODB_DB_NAME);
      this.data = await mongoAdapter.hydrateAll();
      this.mode = 'mongodb';
      this.loaded = true;
      logger.info('Storage initialized in MongoDB mode', {
        dbName: env.MONGODB_DB_NAME,
        orgs: this.data.organizations.length,
        workflows: this.data.workflows.length,
      });
      return;
    }

    this.mode = 'json-dev';
    this.load();
  }

  public load(): void {
    if (this.loaded) return;
    if (process.env.NODE_ENV === 'production') {
      throw new Error('JSON file storage is disabled when NODE_ENV=production. Configure MONGODB_URI.');
    }
    this.loadFromDiskInternal();
  }

  public reloadFromDisk(): void {
    if (this.mode === 'mongodb') {
      throw new Error('reloadFromDisk is only available in json-dev mode.');
    }
    this.loaded = false;
    this.loadFromDiskInternal();
  }

  public setPathForTests(filePath: string | null): void {
    this.customPathForTests = filePath;
  }

  private resolveDbPath(): string {
    return this.customPathForTests || DB_PATH;
  }

  private loadFromDiskInternal(): void {
    const dbPath = this.resolveDbPath();
    const dir = path.dirname(dbPath);
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      if (fs.existsSync(dbPath)) {
        const raw = fs.readFileSync(dbPath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<DatabaseSchema>;
        this.data = {
          ...emptySchema(),
          ...parsed,
        };
      } else {
        this.data = emptySchema();
        this.flushSync();
      }
      this.loaded = true;
      logger.info('Persistent JSON store initialized (dev/preview mode)', {
        path: dbPath,
        orgs: this.data.organizations.length,
        workflows: this.data.workflows.length,
      });
    } catch (err) {
      logger.error('Failed to load store file; starting clean', { error: String(err) });
      this.data = emptySchema();
      this.loaded = true;
    }
  }

  public get state(): DatabaseSchema {
    if (!this.loaded) this.load();
    return this.data;
  }

  public save(): void {
    if (this.mode === 'mongodb') {
      mongoAdapter.scheduleSync(() => this.data);
      return;
    }
    if (this.writeTimer) return;
    this.writePending = true;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      if (this.writePending) {
        this.writePending = false;
        this.flushSync();
      }
    }, 60);
    this.writeTimer.unref?.();
  }

  public flushSync(): void {
    if (this.mode === 'mongodb') {
      void mongoAdapter.syncNow(this.data);
      return;
    }
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
      this.writePending = false;
    }
    const dbPath = this.resolveDbPath();
    const dir = path.dirname(dbPath);
    try {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${dbPath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmpPath, dbPath);
    } catch (err) {
      logger.error('Failed to flush store file', { error: String(err) });
    }
  }

  public async flushAsync(): Promise<void> {
    if (this.mode === 'mongodb') {
      await mongoAdapter.syncNow(this.data);
      return;
    }
    this.flushSync();
  }

  public async close(): Promise<void> {
    await this.flushAsync();
    if (this.mode === 'mongodb') {
      await mongoAdapter.close();
    }
  }

  public async ping(): Promise<boolean> {
    if (this.mode === 'mongodb') {
      return mongoAdapter.ping();
    }
    return this.loaded;
  }

  public async refreshFromMongo(): Promise<void> {
    if (this.mode === 'mongodb' && mongoAdapter.isConnected()) {
      this.data = await mongoAdapter.hydrateAll();
    }
  }

  public resetForTests(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
      this.writePending = false;
    }
    this.mode = 'json-dev';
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
