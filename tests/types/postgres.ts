import { assertPostgresCancellation, createPostgresCancellationTester } from 'cancel-contract';
import type { PostgresTestDatabase, PostgresCancellationVerification, PostgresCancellationOptions } from 'cancel-contract';

declare const disposable: PostgresTestDatabase;
const defaults: Omit<PostgresCancellationOptions,'path'> = {
  database: () => disposable,
  app: db => async (_req,res) => {
    const client = await db.connect();
    try { await client.query('SELECT pg_sleep($1)',[1]); res.end('ok'); }
    finally { client.release(); }
  },
};
const check = createPostgresCancellationTester(defaults);
const first: Promise<PostgresCancellationVerification> = check('/db');
const second: Promise<PostgresCancellationVerification> = assertPostgresCancellation({...defaults,path:'/db',method:'POST',headers:{'content-type':'application/json'},body:'{}',expectedStatus:201});
void first;
void second;
// @ts-expect-error app factory and real database factory required
void assertPostgresCancellation({path:'/db'});

const contextual = createPostgresCancellationTester({
  database: () => ({...disposable,appContext:{value: 1}}),
  app: (_db, context) => (_req,res) => {
    const value: number | undefined = context?.value;
    res.end(String(value));
  }
});
void contextual('/db');

const transaction = createPostgresCancellationTester({
  database: () => disposable,
  transaction:true,
  app: db => async (_req,res) => {
    const lease=await db.connect();
    try {
      await lease.query('BEGIN');
      await lease.query('SELECT pg_sleep($1)',[1]);
      await lease.query('COMMIT');
      res.end('ok');
    } catch {
      await lease.query('ROLLBACK');
    } finally { lease.release(); }
  }
});
void transaction('/db');
