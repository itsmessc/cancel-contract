import { runScenario } from './scenario.mjs';

const broken = process.argv.includes('--broken');
const result = await runScenario({ cooperative: !broken });
console.log(broken ? 'Intentionally broken implementation' : 'Cooperative implementation');
console.log(result.status + ': ' + result.reason);
for (const event of result.evidence) console.log(event.ms.toFixed(1) + ' ms ' + event.name);
console.log('Owned resources after cleanup:', JSON.stringify(result.cleanup));
process.exitCode = result.status === 'PASS' ? 0 : 1;
