import { assertCancellation, formatResult } from 'cancel-contract';
import { createApp } from './app.mjs';

try {
  const {cancellation}=await assertCancellation({
    app: upstreamUrl=>createApp(upstreamUrl,{broken:process.argv.includes('--broken')}),
    path:'/search',
    ...(process.argv.includes('--stream')?{phase:'stream'}:{})
  });
  console.log(formatResult(cancellation));
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
