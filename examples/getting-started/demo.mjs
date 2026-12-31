import { assertCancellation, ContractAssertionError, formatResult } from 'cancel-contract';
import { createApp } from './app.mjs';

const broken = process.argv.includes('--broken');
try {
  const { connected, cancellation } = await assertCancellation({
    app: searchUrl => createApp({ searchUrl, broken }),
    path: '/api/search',
    withinMs: 500,
    controlWithinMs: 1500
  });
  console.log('Connected control: ' + connected.status);
  console.log(formatResult(cancellation));
} catch (error) {
  if (error instanceof ContractAssertionError) console.error(formatResult(error.result));
  else console.error(error.message);
  process.exitCode = 1;
}
