# Contributing

Thanks for improving cancellation testing. Please open an issue describing the real use case before larger changes. Include a small reproducible app, supported Node version, expected cancellation behavior and an independent way to observe it. Avoid production URLs, customer data, raw secrets and credentials.

Use supported Node.js and install locked dependencies:

~~~bash
npm ci --ignore-scripts
npm run lint
npm test
npm run typecheck
npm run verify:examples
npm run verify:pack -- --publishable-candidate
npm run verify:consumer -- --publishable-candidate
~~~

Keep tests isolated to synthetic local resources. Include both a cooperative and genuinely broken scenario for new features, and a normal completion case. Cleanup must not be counted as successful cancellation. No new runtime dependency without justification. Do not run npm publish for a contribution. Review the developer guide and core contract documentation for semantics.

By submitting a contribution, you agree to license it under the repository's MIT license.
