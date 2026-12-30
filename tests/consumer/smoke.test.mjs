import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import schema from 'cancel-contract/result.schema.json' with {type:'json'};
import { defineContract, stalledUpstream, assertHttpContract, ContractAssertionError, resultJSON, toReport } from 'cancel-contract';

const zero={servers:0,serverSockets:0,exchanges:0,timers:0};
const capabilities=['started','cancelled','completed','released','failed'];
function scenario(cooperative,phase,action='disconnect'){
  const contract=defineContract({action,withinMs:250,barriers:['work'],operations:[
    {id:'work',policy:action==='connected'?'should-complete':'should-cancel',capabilities,required:['released']},
  ]});
  const options={phase,async prepare({scope,probe}){
    const f=await stalledUpstream(scope,probe('work'),phase);
    const target=await scope.listen((_req,res)=>{
      const hop=scope.request(f.target,'/',{onResponse(upstream){
        if(!res.destroyed){res.writeHead(upstream.statusCode??502);upstream.pipe(res);}
      }});
      res.once('close',()=>{if(!res.writableFinished&&cooperative)hop.abort();});
    });
    return {target,waitForStarted:signal=>f.waitForStarted(signal),complete:()=>{f.release();}};
  }};
  return {contract,options};
}

test('resolve installed tarball rather than workspace and enforce public exports',async()=>{
  const installed=join(process.cwd(),'node_modules','cancel-contract');
  assert.ok(!lstatSync(installed).isSymbolicLink());
  assert.equal(realpathSync(fileURLToPath(import.meta.resolve('cancel-contract'))),realpathSync(join(installed,'dist/index.js')));
  const p=JSON.parse(readFileSync(join(installed,'package.json'),'utf8'));
  assert.equal(p.version,process.env.CANCELCONTRACT_EXPECT_VERSION);
  assert.ok(['true','false'].includes(process.env.CANCELCONTRACT_EXPECT_PRIVATE));
  assert.equal(p.private,process.env.CANCELCONTRACT_EXPECT_PRIVATE==='true');assert.equal(p.type,'module');assert.equal(p.license,'MIT');
  assert.equal(Object.keys(p.dependencies??{}).length,0);
  assert.equal(schema.title,'CancelContract result report v1');
  assert.equal(schema.$schema,'https://json-schema.org/draft/2020-12/schema');
  await assert.rejects(import('cancel-contract/dist/core/ledger.js'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'});
  const required=createRequire(import.meta.url)('cancel-contract');
  const imported=await import('cancel-contract');
  assert.equal(required,imported);
  assert.equal(required.ContractAssertionError,ContractAssertionError);
});
for(const phase of ['pre-headers','stream']){
  test('fresh consumer '+phase+' cooperative passes',async()=>{
    const {contract,options}=scenario(true,phase);
    const result=await assertHttpContract(contract,options);
    assert.equal(result.status,'PASS');assert.deepEqual(result.transport.cleanupResources,zero);
    assert.deepEqual(JSON.parse(resultJSON(result)),toReport(result));
  });
  test('fresh consumer '+phase+' broken rejects',async()=>{
    const {contract,options}=scenario(false,phase);
    await assert.rejects(assertHttpContract(contract,options),error=>{
      assert.ok(error instanceof ContractAssertionError);assert.equal(error.result.status,'CONTRACT_VIOLATION');
      assert.ok(error.result.assessment.findings.some(f=>f.code==='REQUIRED_MISSING'&&f.operation===1&&f.signal==='cancelled'));
      assert.deepEqual(error.result.transport.cleanupResources,zero);return true;
    });
  });
}
test('fresh consumer connected positive control completes normally',async()=>{
  const {contract,options}=scenario(false,'pre-headers','connected');
  const result=await assertHttpContract(contract,options);
  assert.equal(result.status,'PASS');assert.equal(result.transport.statusCode,200);
  assert.deepEqual(result.transport.cleanupResources,zero);
});
