import test from 'node:test';
import assert from 'node:assert/strict';
import { defineContract, EventLedger, evaluate, runContract, parseContract } from '../../dist/index.js';

const spec={action:'disconnect',withinMs:10,barriers:['work'],operations:[{id:'work',policy:'should-cancel',capabilities:['started','cancelled','completed','failed']}]};
test('duplicate start cannot hide a second occurrence of the same operation',()=>{
  let now=0;const l=new EventLedger(defineContract(spec),()=>now),p=l.probe('work');
  p.emit('started');l.markAction('disconnect');p.emit('started');p.emit('cancelled');now=10;l.sealObservation();
  const r=evaluate(l);assert.equal(r.status,'INVALID_SCENARIO');assert.ok(r.assessment.findings.some(f=>f.code==='DUPLICATE_START'));
});
test('runner refuses to trigger action on already completed work',async()=>{
  let called=false;
  const r=await runContract(defineContract(spec),{
    setup(ctx){const p=ctx.probe('work');p.emit('started');p.emit('completed');},
    action(){called=true;},cleanup(){},
  });
  assert.equal(called,false);assert.equal(r.status,'INVALID_SCENARIO');assert.ok(r.assessment.findings.some(f=>f.code==='BARRIER_TERMINATED'));
});
test('arrays with hidden extras rejected',()=>{
  const barriers=['work'];barriers.secret='secret-token';
  assert.throws(()=>parseContract({...spec,barriers}),/unknownField/);
});
test('new clock fault during cleanup cannot change original observation result',()=>{
  let now=0;const l=new EventLedger(defineContract(spec),()=>now),p=l.probe('work');
  p.emit('started');l.markAction('disconnect');p.emit('cancelled');now=10;l.sealObservation();
  now=5;p.emit('completed');assert.equal(l.cleanupFault,true);assert.equal(evaluate(l).status,'PASS');
});
