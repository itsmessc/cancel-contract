# Try CancelContract in a real project

This is a short, optional pilot for maintainers of Node.js or Express APIs.
Allow about 15 minutes. Use a local test environment and a route that calls a
slow downstream HTTP service. Do not use production credentials or endpoints.

## Get started

1. Use Node 22.24+ (22.x) or 24.14+ (24.x).
2. In your project, run `npm install --save-dev cancel-contract@0.2.0`.
3. Follow the [getting-started guide](GETTING-STARTED.md) to make a test-only
   app factory that accepts the downstream URL. Return the real handler without
   calling `listen()`. The guide includes a complete Node example.
4. Add a test like this, adapting the factory and route to your app:

   ~~~js
   import test from 'node:test';
   import { createCancellationTester } from 'cancel-contract';
   import { createApp } from './app.mjs';

   const check = createCancellationTester({
     app: url => createApp({ searchUrl: url })
   });
   test('search cancels when the client leaves', () => check('/api/search'));
   ~~~

   Run `node --test app.test.mjs`, or your usual test command.
5. Confirm a normal request succeeds and the cancellation test passes. If
   practical, temporarily disable cancellation propagation in a local copy
   and confirm the test fails, then restore it.

The app must already propagate cancellation. A pass checks the controlled HTTP
upstream, not arbitrary database or AI work. See the
[PostgreSQL guide](POSTGRES.md) and [provider guide](AI-PROVIDER.md) for
separate evidence requirements. Do not point these tests at production.

## Feedback to share

- Did setup take under 15 minutes? What step was unclear?
- Did the normal and deliberately broken cases produce useful results?
- What framework and Node version did you use?
- What would make this useful enough to keep in CI?

Share only a minimal reproduction or redacted output. Do not post credentials,
private URLs, customer data or production logs. Report reproducible bugs in
[GitHub Issues](https://github.com/itsmessc/cancel-contract/issues).

## Invitation draft

I'm testing CancelContract, a Node.js tool that checks whether a backend stops
a controlled downstream HTTP request when its client disconnects. Would you
try it on one local route and tell me where setup or the result is confusing?
The guide is here: https://github.com/itsmessc/cancel-contract/blob/main/docs/PILOT.md
