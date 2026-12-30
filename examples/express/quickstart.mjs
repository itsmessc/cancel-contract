import express from 'express';
import { createCancellationTester, formatResult } from 'cancel-contract';
import { createApp } from '../node-http/app.mjs';

// Substitute the URL in your usual createApp(config) factory.
function createExpressApp(upstreamUrl) {
  const app=express();
  app.get('/search',createApp(upstreamUrl,{broken:process.argv.includes('--broken')}));
  return app;
}
try {
  const check=createCancellationTester({
    app:createExpressApp,
    ...(process.argv.includes('--stream')?{phase:'stream'}:{})
  });
  const {cancellation}=await check('/search');
  console.log(formatResult(cancellation));
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
