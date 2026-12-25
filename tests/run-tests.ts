import { spawn } from 'node:child_process';
import { MongoClient } from 'mongodb';

const uri = process.env.FLOWPILOT_TEST_MONGODB_URI || 'mongodb://127.0.0.1:27019/flowpilot_test';
const dbName = 'flowpilot_test';
const client = new MongoClient(uri);

async function clean(): Promise<void> {
  await client.connect();
  await client.db(dbName).dropDatabase();
}

await clean();
const child = spawn(
  process.execPath,
  ['--import', 'tsx', '--test', 'tests/engine.test.ts', 'tests/production.test.ts'],
  {
    cwd: process.cwd(),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      MONGODB_URI: uri,
      MONGODB_DB_NAME: dbName,
    },
    stdio: 'inherit',
  }
);

const code = await new Promise<number>((resolve) => child.on('exit', resolve));
await clean();
await client.close();
process.exitCode = code ?? 1;
