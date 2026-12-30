import test from 'node:test';
import assert from 'node:assert/strict';
import { defineContract, EventLedger, evaluate, formatResult, resultJSON } from '../../dist/index.js';

function fixture(overrides = {}) {
  let now = 100;
  const contract = defineContract({
    action: 'disconnect', withinMs: 10, barriers: ['upstream'],
    operations: [{ id: 'upstream', policy: 'should-cancel',
      capabilities: ['started','cancelled','completed','failed','released'], required: ['released'] }], ...overrides,
  });
  const ledger = new EventLedger(contract, () => now);
  const p = ledger.probe('upstream');
  return { ledger, p, step: delta => { now += delta; }, finish() { ledger.sealObservation(); return evaluate(ledger); } };
}
function begin(f) {
  f.p.emit('started'); f.step(1); f.ledger.markAction(f.ledger.contract.action);
}
function good(f) { f.p.emit('cancelled'); f.p.emit('released'); }
function code(r, c) { assert.ok(r.assessment.findings.some(f => f.code === c), resultJSON(r)); }

test('stable order at identical timestamps, inclusive deadline, immutable snapshot', () => {
  const f = fixture();
  f.p.emit('started'); f.ledger.markAction('disconnect'); f.step(10); good(f);
  const result = f.finish();
  assert.equal(result.status, 'PASS');
  assert.deepEqual(result.timeline.map(e => e.seq), [1,2,3,4]);
  assert.deepEqual(result.timeline.map(e => e.ms), [0,0,10,10]);
  assert.ok(Object.isFrozen(result.timeline) && Object.isFrozen(result.timeline[0]));
  assert.equal(result.deadlineMs, 10); assert.equal(result.schemaVersion, 1);
});

test('missing start and action are invalid, never a vacuous pass', () => {
  const f = fixture(); f.ledger.markAction('disconnect'); good(f); f.step(10);
  const r = f.finish(); assert.equal(r.status, 'INVALID_SCENARIO'); code(r,'BARRIER_MISSING');
  const g = fixture(); g.p.emit('started'); g.step(10);
  const r2 = g.finish(); assert.equal(r2.status, 'INVALID_SCENARIO'); code(r2,'ACTION_MISSING');
});
test('start AFTER action at same instant does not satisfy barrier', () => {
  const f = fixture(); f.ledger.markAction('disconnect'); f.p.emit('started'); good(f); f.step(10);
  const r = f.finish(); assert.equal(r.status, 'INVALID_SCENARIO'); code(r,'BARRIER_MISSING');
});
test('already completed work is not proof of cancellation', () => {
  const f = fixture(); f.p.emit('started'); f.p.emit('completed'); f.ledger.markAction('disconnect'); good(f); f.step(10);
  const r = f.finish(); assert.equal(r.status, 'INVALID_SCENARIO'); code(r,'BARRIER_TERMINATED');
});
test('wrong cancellation mechanism and duplicate action are invalid', () => {
  const f = fixture(); f.p.emit('started'); f.ledger.markAction('server-deadline'); f.ledger.markAction('disconnect');
  f.step(10); const r = f.finish(); assert.equal(r.status,'INVALID_SCENARIO');
  code(r,'ACTION_WRONG'); code(r,'ACTION_DUPLICATE');
});
test('incomplete observation window cannot pass even if all requirements arrived', () => {
  const f = fixture(); begin(f); good(f); f.step(9);
  const r = f.finish(); assert.equal(r.status,'INVALID_SCENARIO'); code(r,'WINDOW_INCOMPLETE');
});
test('missing release or cancellation violates contract, late evidence distinguished', () => {
  const f = fixture(); begin(f); f.p.emit('cancelled'); f.step(11); f.p.emit('released');
  const r = f.finish(); assert.equal(r.status,'CONTRACT_VIOLATION'); code(r,'REQUIRED_LATE');
  const g = fixture(); begin(g); g.step(10); const rr = g.finish();
  assert.equal(rr.status,'CONTRACT_VIOLATION'); assert.equal(rr.assessment.findings.filter(f => f.code==='REQUIRED_MISSING').length,2);
});
test('contradictory forbidden evidence overrides otherwise successful events', () => {
  const f = fixture(); begin(f); good(f); f.step(10); f.p.emit('completed');
  const r = f.finish(); assert.equal(r.status,'CONTRACT_VIOLATION'); code(r,'FORBIDDEN_OBSERVED');
});
test('forbidden events outside declared bound are retained but not violations', () => {
  const f = fixture(); begin(f); good(f); f.step(11); f.p.emit('completed');
  assert.equal(f.finish().status,'PASS');
});
test('missing or unavailable capability cannot pass, even when positive evidence exists', () => {
  const f = fixture({ operations: [{ id:'upstream', policy:'should-cancel', capabilities:['started','cancelled','released'], required:['released'] }] });
  begin(f); good(f); f.step(10); const r = f.finish();
  assert.equal(r.status,'MISSING_CAPABILITY'); code(r,'CAPABILITY_MISSING');
  const g = fixture(); begin(g); good(g); g.p.unavailable('completed'); g.step(10);
  const rr = g.finish(); assert.equal(rr.status,'MISSING_CAPABILITY'); code(rr,'CAPABILITY_MISSING');
});
test('absence of observable forbidden event is bounded, loss after deadline is irrelevant', () => {
  const f = fixture(); begin(f); good(f); f.step(11); f.p.unavailable('completed');
  assert.equal(f.finish().status,'PASS');
});
test('durable work can complete while request work cancels; optional probes are observe-only', () => {
  const f = fixture({ barriers:['upstream','durable'], operations: [
    { id:'upstream', policy:'should-cancel', capabilities:['started','cancelled','completed','failed'] },
    { id:'durable', policy:'should-complete', capabilities:['started','cancelled','completed','failed'] },
    { id:'optional', policy:'observe-only', capabilities:[] },
  ] });
  const d = f.ledger.probe('durable'); d.emit('started'); begin(f); f.p.emit('cancelled'); d.emit('completed'); f.step(10);
  assert.equal(f.finish().status,'PASS');
});
test('durable cancellation is a violation; connected control requires normal completion', () => {
  const overrides = { operations:[{ id:'upstream', policy:'should-complete', capabilities:['started','cancelled','completed','failed'] }] };
  const f = fixture(overrides); begin(f); f.p.emit('cancelled'); f.step(10);
  assert.equal(f.finish().status,'CONTRACT_VIOLATION');
  const g = fixture({ ...overrides, action:'connected' }); begin(g); g.p.emit('completed'); g.step(10);
  assert.equal(g.finish().status,'PASS');
});
test('client and server deadlines are distinct accepted actions', () => {
  for (const action of ['client-deadline','server-deadline']) {
    const f = fixture({ action }); begin(f); good(f); f.step(10);
    assert.equal(f.finish().status,'PASS');
  }
});
test('cleanup events never repair observation failure, closed probe refuses new evidence', () => {
  const f = fixture(); begin(f); f.step(10); f.ledger.sealObservation(); good(f);
  const r = evaluate(f.ledger); assert.equal(r.status,'CONTRACT_VIOLATION');
  assert.ok(r.timeline.some(e => e.phase==='cleanup')); f.ledger.close();
  assert.equal(f.p.emit('released'),false);
});
test('interleaving two ledgers with identical operation IDs cannot cross-contaminate', () => {
  const a = fixture(), b = fixture(); begin(a); begin(b); good(a); a.step(10); b.step(10);
  assert.equal(a.finish().status,'PASS'); assert.equal(b.finish().status,'CONTRACT_VIOLATION');
});
test('undeclared signals and invalid monotonic clock fail closed', () => {
  const a = fixture(); begin(a); assert.equal(a.p.emit('secret-token'),false); good(a); a.step(10);
  assert.equal(a.finish().status,'INFRA_FAILURE');
  const b = fixture(); begin(b); b.step(-2); good(b); b.step(12);
  assert.equal(b.finish().status,'INFRA_FAILURE');
});
test('bounded ledger cannot silently drop evidence and pass', () => {
  const f = fixture(); begin(f); good(f);
  for(let i=0;i<4096;i++) f.p.emit('released');
  f.step(10); const r = f.finish(); assert.equal(r.status,'INFRA_FAILURE'); assert.equal(r.timeline.length,4096);
});
test('report uses ordinals, not caller ids or payloads', () => {
  const secret = 'bearer_verysecret';
  const c = defineContract({ action:'disconnect', withinMs:10, barriers:[secret],
    operations:[{ id:secret, policy:'should-cancel', capabilities:['started','cancelled','completed','failed'] }] });
  let now=0; const l = new EventLedger(c,()=>now); const p=l.probe(secret); p.emit('started'); l.markAction('disconnect'); now=10; l.sealObservation();
  const r=evaluate(l);
  assert.match(formatResult(r), /operation #1 cancelled/);
  assert.doesNotMatch(formatResult(r), /verysecret/); assert.doesNotMatch(resultJSON(r),/verysecret/);
  assert.equal(JSON.parse(resultJSON(r)).schemaVersion,1);
});
