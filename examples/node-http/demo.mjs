import { assertHttpContract, ContractAssertionError, formatResult } from 'cancel-contract';
import { createNodeScenario } from './scenario.mjs';
const {contract,options}=createNodeScenario({
  cooperative:!process.argv.includes('--broken'),
  phase:process.argv.includes('--stream')?'stream':'pre-headers',
});
try {
  const result=await assertHttpContract(contract,options);
  console.log(formatResult(result));
} catch(error) {
  if(!(error instanceof ContractAssertionError))throw error;
  console.error(error.message);
  process.exitCode=1;
}
