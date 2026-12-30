import test from 'node:test';
import assert from 'node:assert/strict';
import { assertHttpContract, ContractAssertionError } from 'cancel-contract';
import { createNodeScenario } from '../../examples/node-http/scenario.mjs';

for(const phase of ['pre-headers','stream']){
  test('node:test public package entry point: real '+phase,async()=>{
    const {contract,options}=createNodeScenario({phase});
    const result=await assertHttpContract(contract,options);
    assert.equal(result.status,'PASS');
    assert.deepEqual(result.transport.cleanupResources,{servers:0,serverSockets:0,exchanges:0,timers:0});
  });
  test('node:test public assertion rejects broken '+phase,async()=>{
    const {contract,options}=createNodeScenario({phase,cooperative:false});
    await assert.rejects(assertHttpContract(contract,options),error=>{
      assert.ok(error instanceof ContractAssertionError);
      assert.equal(error.code,'ERR_CANCEL_CONTRACT');
      assert.equal(error.result.status,'CONTRACT_VIOLATION');
      assert.ok(error.result.assessment.findings.some(f=>f.code==='REQUIRED_MISSING'&&f.operation===1&&f.signal==='cancelled'));
      assert.deepEqual(error.result.transport.cleanupResources,{servers:0,serverSockets:0,exchanges:0,timers:0});
      return true;
    });
  });
}
