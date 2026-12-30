# Compatibility

CancelContract is an early-release Node.js testing package that supports ESM and CommonJS. Supported engine ranges are Node 22.24.0+ in the 22.x line and Node 24.14.0+ in the 24.x line. JavaScript and TypeScript consumers are supported.

## Verified engineering

The core and simplified API introduced in the preceding release candidate were tested locally using Node 24.14.0 with npm 11.9.0 on Windows x64 and Ubuntu WSL2 x64: 128 source tests and 15 independent installed-artifact tests per platform, plus compiler/declaration checks, lint, healthy and deliberately broken demos, and dependency audits. The 11 focused simplified-API tests were also run on Windows Node 22.24.0 and 24.24.0. Those focused runs are not full package-matrix coverage. The repository's hosted CI is configured for Node 22.24.0, 24.14.0 and 24.24.0 on Windows, Linux and macOS; consult Actions for observed results, not implied coverage.

## Module formats

On supported Node.js versions, both `import` and `require('cancel-contract')` load the same synchronous ESM module graph. There is no duplicate CommonJS build or duplicated class/state identity. Node's built-in ESM loading from CommonJS is used, so no compatibility wrapper, transpilation, or runtime dependency is required. Do not disable Node's ESM loading from CommonJS with a runtime flag. TypeScript 5.9.3 with `module: "NodeNext"` and `moduleResolution: "NodeNext"` verifies both ESM imports and the explicitly CommonJS `.cts` form `import cancel = require('cancel-contract')`. Older TypeScript and legacy module resolution are not specifically tested.

## Scope

- Local test-owned HTTP/1.1 GET only, pre-headers/first received stream chunk, disconnect/client deadline and connected control; an advanced app-controlled server deadline is supported before headers.
- Actual Node HTTP and Express applications, node:test and Vitest. No built-in database, AI provider, Fastify or Next.js adapter claim.
- No Deno, Bun or browser runtime support, HTTPS, HTTP/2, WebSockets or upload testing.
- The simple helper observes one controlled HTTP dependency; advanced callers supply independently verified probes. A socket close is not evidence of a remote provider stopping computation or billing.
- No runtime dependencies. TypeScript 5.9.3 is used for source compilation. Development tools and dependencies are locked; audit results are time-specific and not a guarantee of security.

Contributions with reproducible compatibility evidence are welcome.
