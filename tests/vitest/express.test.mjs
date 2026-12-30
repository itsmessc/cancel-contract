import { describe,expect,it } from 'vitest';
import { assertHttpContract,ContractAssertionError,toReport } from 'cancel-contract';
import { createExpressScenario } from '../../examples/express/scenario.mjs';

describe('public API in Vitest against real Express 5',()=>{
  it.each(['pre-headers','stream'])('passes cooperative %s',async phase=>{
    const {contract,options}=createExpressScenario({phase});
    const result=await assertHttpContract(contract,options);
    expect(result.status).toBe('PASS');
    expect(result.transport.cleanupResources).toEqual({servers:0,serverSockets:0,exchanges:0,timers:0});
    if(phase==='stream')expect(result.transport.chunksSeen).toBeGreaterThan(0);
    expect(toReport(result).schemaVersion).toBe(1);
  });
  it.each(['pre-headers','stream'])('rejects broken %s with structured failure',async phase=>{
    const {contract,options}=createExpressScenario({phase,cooperative:false});
    const task=assertHttpContract(contract,options);
    await expect(task).rejects.toBeInstanceOf(ContractAssertionError);
    await expect(task).rejects.toMatchObject({
      code:'ERR_CANCEL_CONTRACT',
      result:{status:'CONTRACT_VIOLATION',cleanup:'passed',
        assessment:{findings:expect.arrayContaining([expect.objectContaining({code:'REQUIRED_MISSING',operation:1,signal:'cancelled'})])}},
    });
    await expect(task).rejects.toThrow(/required event not observed before deadline/);
  });
});
