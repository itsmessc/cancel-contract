import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Pool, Client } from 'pg';
import { assertPostgresCancellation, createPostgresCancellationTester, ContractAssertionError } from 'cancel-contract';

const url = process.env.CANCELCONTRACT_DISPOSABLE_PG_URL;
if (!url) throw new Error('Set CANCELCONTRACT_DISPOSABLE_PG_URL to a dedicated local disposable test database');
const parsed = new URL(url);
if (parsed.protocol !== 'postgresql:' || parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/cancelcontract_test' || !parsed.port) {
  throw new Error('Postgres integration tests require a loopback-only dedicated cancelcontract_test database');
}
const connection = { connectionString:url, connectionTimeoutMillis:2000, query_timeout:5000 };
const terminalCode = error => error instanceof ContractAssertionError;

function createScenario({cancel = true, release = true, duration = 1.3, action = 'disconnect', observerSamePool=false, request, statement, transaction=false, rollback=true, commit=true, endOnCancel}={}) {
  let factories = 0;
  const database = async () => {
    factories++;
    const pool = new Pool({...connection,max:1});
    const observer = new Client(connection);
    const ownCancel = new Client(connection);
    let connectedObserver=false, connectedCancel=false;
    try {
      await observer.connect(); connectedObserver=true;
      await ownCancel.connect(); connectedCancel=true;
      return {pool,observer:observerSamePool?pool:observer,appContext:ownCancel, async close(){
        await Promise.all([pool.end(), observer.end(), ownCancel.end()]);
      }};
    } catch(error) {
      await Promise.allSettled([pool.end(), ...(connectedObserver?[observer.end()]:[]), ...(connectedCancel?[ownCancel.end()]:[])]);
      throw error;
    }
  };
  const app = (db, applicationCancel) => async(req,res) => {
    if (request) {
      const chunks=[];
      for await (const chunk of req) chunks.push(chunk);
      assert.equal(req.method,request.method);
      assert.equal(req.headers['content-type'],request.headers['content-type']);
      assert.deepEqual(Buffer.concat(chunks),Buffer.from(request.body));
    }
    const lease=await db.connect();
    const abort = () => {
      if(cancel && !res.writableFinished) {
        // This belongs to the application, not the observer/harness.
        void applicationCancel.query('SELECT pg_cancel_backend($1)',[lease.pid]).catch(()=>{});
      }
    };
    res.once('close',abort);
    try {
      if(transaction) await lease.query('BEGIN');
      await (statement ? lease.query(statement) : lease.query('SELECT pg_sleep($1)', [duration]));
      if(transaction) await lease.query(commit?'COMMIT':'ROLLBACK');
      if (!res.destroyed) res.writeHead(request?.expectedStatus??200).end('done');
    } catch {
      if(transaction && rollback) {
        // Application-driven transaction cleanup. No probe command can satisfy this.
        await lease.query(endOnCancel??'ROLLBACK').catch(()=>{});
      }
      if (!res.destroyed) res.writeHead(500).end('query failed');
    } finally {
      res.removeListener('close',abort);
      // The broken leak case releases only on normal response, never after an abort.
      if(release || res.writableFinished) lease.release();
    }
  };
  return {
    options:{database,app,path:'/db-search',action,withinMs:600,controlWithinMs:2300,pollMs:15,setupTimeoutMs:6000,cleanupTimeoutMs:6000,transaction,...request,
      ...(action==='client-deadline'?{clientDeadlineMs:40}:{})},
    count:()=>factories
  };
}

test('real PostgreSQL query cancel and independently checked lease reuse', {timeout:20_000}, async()=>{
  const scenario=createScenario();
  const {path,...defaults}=scenario.options;
  const check=createPostgresCancellationTester(defaults);
  const result=await check(path);
  assert.equal(scenario.count(),2);
  assert.equal(result.connected.status,'PASS');
  assert.equal(result.cancellation.status,'PASS');
  for(const run of [result.connected,result.cancellation]) {
    const databaseEvents=run.timeline.filter(e=>e.kind==='signal'&&e.operation===1);
    assert.deepEqual(databaseEvents.map(e=>e.signal),['started',run.action==='connected'?'completed':'cancelled','released']);
    assert.ok(databaseEvents[0].ms<=run.actionMs);
    assert.ok(databaseEvents[2].ms<=run.deadlineMs);
    assert.equal(run.cleanup,'passed');
  }
});

test('client-deadline is also a real DB cancellation', {timeout:20_000},async()=>{
  const result=await assertPostgresCancellation(createScenario({action:'client-deadline'}).options);
  assert.equal(result.cancellation.action,'client-deadline');
  assert.equal(result.cancellation.status,'PASS');
});

test('a missing app cancellation leaves SQL running and violates the bound', {timeout:20_000},async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({cancel:false}).options), error=>{
    assert.ok(terminalCode(error));
    assert.equal(error.result.action,'disconnect');
    assert.equal(error.result.status,'CONTRACT_VIOLATION');
    assert.ok(error.result.assessment.findings.some(f=>f.operation===1&&f.signal==='cancelled'&&f.code==='REQUIRED_MISSING'));
    assert.ok(error.result.timeline.filter(e=>e.phase!=='cleanup'&&e.kind==='signal'&&e.operation===1).every(e=>e.signal!=='cancelled'));
    return true;
  });
});

test('canceled SQL with a leaked client cannot pass release verification', {timeout:20_000},async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({release:false}).options),error=>{
    assert.ok(terminalCode(error));
    assert.equal(error.result.action,'disconnect');
    assert.equal(error.result.status,'CONTRACT_VIOLATION');
    assert.ok(error.result.assessment.findings.some(f=>f.operation===1&&f.signal==='released'&&f.code==='REQUIRED_MISSING'));
    assert.ok(error.result.timeline.some(e=>e.kind==='signal'&&e.operation===1&&e.signal==='cancelled'&&e.phase==='observation'));
    return true;
  });
});

test('same-pool observer cannot fake independent evidence', {timeout:20_000},async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({observerSamePool:true}).options),error=>{
    assert.ok(terminalCode(error));
    assert.notEqual(error.result.status,'PASS');
    assert.equal(error.result.action,'connected');
    return true;
  });
});

test('parallel route checks isolate SQL markers, connections and application cancel context', {timeout:20_000},async()=>{
  const scenario=createScenario();
  const {path,...defaults}=scenario.options;
  const check=createPostgresCancellationTester(defaults);
  const results=await Promise.all([check(path),check('/second')]);
  assert.equal(scenario.count(),4);
  assert.ok(results.every(result=>result.cancellation.status==='PASS'&&result.connected.status==='PASS'));
});

test('a full POST JSON body and expected 201 control reach actual PostgreSQL cancellation', {timeout:20_000},async()=>{
  const request={method:'POST',headers:{'content-type':'application/json'},body:Buffer.from('{"search":"test"}'),expectedStatus:201};
  const result=await assertPostgresCancellation(createScenario({request}).options);
  assert.equal(result.connected.transport.statusCode,201);
  assert.equal(result.cancellation.status,'PASS');
  assert.ok(result.cancellation.timeline.some(e=>e.kind==='signal'&&e.operation===1&&e.signal==='cancelled'&&e.phase==='observation'));
});

test('multiple SQL statements are rejected by the extended protocol, even without parameters', {timeout:20_000},async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({statement:'SELECT pg_sleep(1.3); SELECT 1'}).options),error=>{
    assert.ok(terminalCode(error));
    assert.notEqual(error.result.status,'PASS');
    assert.equal(error.result.action,'connected');
    return true;
  });
});

test('explicit transaction: real BEGIN, connected COMMIT, cancellation ROLLBACK, and same-backend reuse', {timeout:20_000}, async()=>{
  const result=await assertPostgresCancellation(createScenario({transaction:true}).options);
  for(const run of [result.connected,result.cancellation]){
    assert.equal(run.status,'PASS');
    const signals=operation=>run.timeline.filter(e=>e.kind==='signal'&&e.operation===operation&&e.phase!=='cleanup').map(e=>e.signal);
    const terminal=run.action==='connected'?'completed':'cancelled';
    assert.deepEqual(signals(1),['started',terminal,'released']);
    assert.deepEqual(signals(2),['started',terminal]);
    assert.equal(run.cleanup,'passed');
    assert.ok(run.timeline.find(e=>e.kind==='signal'&&e.operation===2&&e.signal===terminal).ms<=run.deadlineMs);
  }
});

test('explicit transaction: app cancels SQL but returns an aborted transaction without ROLLBACK', {timeout:20_000}, async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({transaction:true,rollback:false}).options),error=>{
    assert.ok(terminalCode(error));
    assert.equal(error.result.action,'disconnect');
    assert.equal(error.result.status,'CONTRACT_VIOLATION');
    assert.ok(error.result.timeline.some(e=>e.kind==='signal'&&e.operation===1&&e.signal==='cancelled'&&e.phase==='observation'));
    assert.ok(error.result.assessment.findings.some(f=>f.operation===2&&f.signal==='cancelled'&&f.code==='REQUIRED_MISSING'));
    assert.ok(error.result.assessment.findings.some(f=>f.operation===1&&f.signal==='released'&&f.code==='REQUIRED_MISSING'));
    return true;
  });
});

test('explicit transaction: rollback succeeds but the application leaks its lease', {timeout:20_000}, async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({transaction:true,release:false}).options),error=>{
    assert.ok(terminalCode(error));
    assert.equal(error.result.action,'disconnect');
    assert.equal(error.result.status,'CONTRACT_VIOLATION');
    assert.ok(error.result.timeline.some(e=>e.kind==='signal'&&e.operation===2&&e.signal==='cancelled'&&e.phase==='observation'));
    assert.ok(error.result.assessment.findings.some(f=>f.operation===1&&f.signal==='released'&&f.code==='REQUIRED_MISSING'));
    return true;
  });
});

test('explicit transaction: application ignores cancellation and its SQL remains running', {timeout:20_000},async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({transaction:true,cancel:false}).options),error=>{
    assert.ok(terminalCode(error));
    assert.equal(error.result.action,'disconnect');
    assert.equal(error.result.status,'CONTRACT_VIOLATION');
    for(const operation of [1,2]) assert.ok(error.result.assessment.findings.some(f=>f.operation===operation&&f.signal==='cancelled'&&f.code==='REQUIRED_MISSING'));
    return true;
  });
});

test('explicit transaction: COMMIT after query cancellation is not explicit ROLLBACK evidence', {timeout:20_000},async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({transaction:true,endOnCancel:'COMMIT'}).options),error=>{
    assert.ok(terminalCode(error));
    assert.equal(error.result.action,'disconnect');
    assert.notEqual(error.result.status,'PASS');
    assert.ok(!error.result.timeline.some(e=>e.kind==='signal'&&e.operation===2&&e.signal==='cancelled'&&e.phase==='observation'));
    return true;
  });
});

test('explicit transaction: normal control must COMMIT rather than roll back', {timeout:20_000},async()=>{
  await assert.rejects(assertPostgresCancellation(createScenario({transaction:true,commit:false}).options),error=>{
    assert.ok(terminalCode(error));
    assert.equal(error.result.action,'connected');
    assert.equal(error.result.status,'CONTRACT_VIOLATION');
    assert.ok(error.result.assessment.findings.some(f=>f.operation===2&&f.signal==='cancelled'&&f.code==='FORBIDDEN_OBSERVED'));
    return true;
  });
});

test('explicit transaction: real connected INSERT commits and canceled INSERT leaves no second row', {timeout:20_000},async()=>{
  const table='cancelcontract_tx_'+randomBytes(8).toString('hex');
  const reader=new Client(connection);
  await reader.connect();
  try {
    await reader.query('CREATE TABLE '+table+' (value integer NOT NULL)');
    const statement='INSERT INTO '+table+'(value) SELECT 1 FROM pg_sleep(1.3)';
    const result=await assertPostgresCancellation(createScenario({transaction:true,statement}).options);
    assert.equal(result.connected.status,'PASS');
    assert.equal(result.cancellation.status,'PASS');
    const count=await reader.query('SELECT count(*)::integer AS rows FROM '+table);
    assert.equal(count.rows[0].rows,1);
  } finally {
    try { await reader.query('DROP TABLE IF EXISTS '+table); } finally { await reader.end(); }
  }
});
