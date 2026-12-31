import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv2020 from 'ajv/dist/2020.js';
import { assertContract,assertScenario,assertHttpContract,ContractAssertionError,defineContract,EventLedger,evaluate,formatResult,resultJSON,toReport } from 'cancel-contract';

const validator=new Ajv2020({strict:true,allErrors:true}).compile(JSON.parse(readFileSync(new URL('../../docs/result.schema.json',import.meta.url),'utf8')));
const contract=defineContract({action:'disconnect',withinMs:10,barriers:['private_token'],operations:[
  {id:'private_token',policy:'should-cancel',capabilities:['started','cancelled','completed','released','failed'],required:['released']},
]});
function driver({broken=false,cleanupFailure=false}={}){
  return {
    setup(ctx){ctx.probe('private_token').emit('started');},
    action(ctx){ctx.markAction('disconnect');if(!broken){const p=ctx.probe('private_token');p.emit('cancelled');p.emit('released');}},
    cleanup(){if(cleanupFailure)throw new Error('private-secret');},
  };
}
test('runner independent assertion returns original typed completed pass',async()=>{
  const r=await assertScenario(contract,driver());
  assert.equal(r.status,'PASS');assert.equal(assertContract(r),r);
  assert.ok(validator(toReport(r)),JSON.stringify(validator.errors));
});
test('failure assertion carries only structural result and actionable timeline',async()=>{
  await assert.rejects(assertScenario(contract,driver({broken:true})),error=>{
    assert.ok(error instanceof ContractAssertionError);
    assert.equal(error.code,'ERR_CANCEL_CONTRACT');
    assert.equal(error.result.status,'CONTRACT_VIOLATION');
    assert.match(error.message,/required event not observed before deadline/);
    assert.doesNotMatch(error.message,/private_token/);
    assert.ok(Object.isFrozen(error.result));
    assert.ok(validator(error.result),JSON.stringify(validator.errors));
    return true;
  });
});
test('cleanup failure cannot pass and preserves original assessment',async()=>{
  await assert.rejects(assertScenario(contract,driver({cleanupFailure:true})),error=>{
    assert.equal(error.result.status,'CLEANUP_FAILURE');
    assert.equal(error.result.assessment.status,'PASS');
    assert.doesNotMatch(error.message,/private-secret/);
    assert.ok(validator(error.result),JSON.stringify(validator.errors));return true;
  });
});
test('manual evaluation with cleanup not-run is not a completed assertion',()=>{
  let clock=0;
  const l=new EventLedger(contract,()=>clock),p=l.probe('private_token');
  p.emit('started');l.markAction('disconnect');p.emit('cancelled');p.emit('released');clock=10;l.sealObservation();
  const r=evaluate(l);assert.equal(r.status,'PASS');assert.equal(r.cleanup,'not-run');
  assert.throws(()=>assertContract(r),ContractAssertionError);
});
test('schema validates normalized HTTP transport result from actual scoped fixture',async()=>{
  const {stalledUpstream}=await import('cancel-contract');
  const r=await assertHttpContract(defineContract({...contract,withinMs:250}),{phase:'pre-headers',async prepare({scope,probe}){
    const fixture=await stalledUpstream(scope,probe('private_token'));
    return {target:fixture.target,waitForStarted:signal=>fixture.waitForStarted(signal)};
  }});
  const report=toReport(r);
  assert.ok(validator(report),JSON.stringify(validator.errors));
  assert.equal(report.transport.clientOperation,2);
  assert.match(formatResult(r),/Owned resources after cleanup: servers=0, sockets=0, exchanges=0, timers=0/);
  assert.deepEqual(JSON.parse(resultJSON(r)),report);
});
test('deterministic projection strips unknown nested values and rounds only presentation times',()=>{
  let clock=0;const l=new EventLedger(contract,()=>clock),p=l.probe('private_token');
  p.emit('started');clock=.1234567;l.markAction('disconnect');clock=1.1234567;p.emit('cancelled');p.emit('released');clock=11.1234567;l.sealObservation();
  const raw=evaluate(l);
  const noisy={...raw,secret:'LEAK',assessment:{...raw.assessment,rawError:'LEAK'},operations:raw.operations.map(o=>({...o,id:'LEAK'})),
    timeline:raw.timeline.map(e=>({...e,url:'LEAK',payload:{secret:'LEAK'}}))};
  const report=toReport(noisy);
  assert.equal(report.actionMs,.123);assert.equal(report.timeline[1].ms,.123);
  assert.equal(raw.actionMs,.1234567);
  assert.deepEqual(report,toReport(raw));
  assert.ok(validator(report),JSON.stringify(validator.errors));
  assert.equal(resultJSON(noisy),resultJSON(raw));assert.doesNotMatch(formatResult(noisy),/LEAK/);
});
test('invalid enum values and malicious raw exception are rejected without reproducing input',async()=>{
  const r=await assertScenario(contract,driver());
  for(const invalid of [{...r,status:'LEAK'},{...r,timeline:[{...r.timeline[0],signal:'LEAK'}]},{...r,actionMs:NaN},
    {...r,get transport(){throw new Error('LEAK');}}]){
    assert.throws(()=>resultJSON(invalid),error=>error.message==='Invalid contract result');
  }
});
test('schema rejects undeclared fields and invalid normalized values',async()=>{
  const r=toReport(await assertScenario(contract,driver()));
  assert.equal(validator({...r,token:'something'}),false);
  assert.equal(validator({...r,timeline:[{...r.timeline[0],body:'something'}]}),false);
  assert.equal(validator({...r,withinMs:0}),false);
});
test('assertion rejects fabricated PASS and copied or deserialized results',async()=>{
  const failed=await (await import('cancel-contract')).runContract(contract,driver({broken:true}));
  const forged={...failed,status:'PASS',assessment:{status:'PASS',findings:[]}};
  assert.throws(()=>assertContract(forged),/original result/);
  const passed=await assertScenario(contract,driver());
  assert.equal(assertContract(passed),passed);
  assert.throws(()=>assertContract({...passed}),/original result/);
  assert.throws(()=>assertContract(JSON.parse(resultJSON(passed))),/original result/);
  assert.equal(toReport(passed).status,'PASS');
});

test('assertion rejects internally inconsistent pass reports',async()=>{
  const r=await assertScenario(contract,driver());
  assert.throws(()=>assertContract({...r,cleanup:'failed'}),ContractAssertionError);
  assert.throws(()=>assertContract({...r,assessment:{status:'CONTRACT_VIOLATION',findings:[]}}),ContractAssertionError);
  assert.throws(()=>assertContract({...r,assessment:{status:'PASS',findings:[{code:'REQUIRED_MISSING'}]}}),ContractAssertionError);
});
