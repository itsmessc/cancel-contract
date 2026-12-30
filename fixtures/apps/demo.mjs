import { proxyScenario } from './proxy.mjs';
import { formatResult } from '../../dist/index.js';
const cooperative=!process.argv.includes('--broken');
const phase=process.argv.includes('--stream')?'stream':'pre-headers';
const action=process.argv.includes('--server-deadline')?'server-deadline':process.argv.includes('--client-deadline')?'client-deadline':'disconnect';
const {result}=await proxyScenario({cooperative,phase,action});
console.log(formatResult(result));
console.log('HTTP transport:', JSON.stringify(result.transport));
process.exitCode=result.status==='PASS'?0:1;
