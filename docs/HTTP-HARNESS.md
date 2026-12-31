# M2 real HTTP harness

Status: implemented experimental local HTTP/1.1 adapter for the strict M1 contract engine. M0's independent spike remains unchanged. The adapter is test tooling, not production cancellation middleware.

## Quick demonstration

~~~sh
npm ci --ignore-scripts
npm run demo:m2
node fixtures/apps/demo.mjs --broken
node fixtures/apps/demo.mjs --stream
node fixtures/apps/demo.mjs --broken --stream
node fixtures/apps/demo.mjs --client-deadline
node fixtures/apps/demo.mjs --server-deadline
~~~

The cooperative proxy forwards cancellation to its outgoing request; the broken proxy differs only by omitting that propagation. The same declared contract passes in the former and fails in the latter. Both eventually close all test-owned resources. Cleanup appears in a separate phase and does not fix a violation.

## Public interface

- `runHttpContract(contract, options)` creates a private HTTP scope, starts one real HTTP/1.1 request (GET, POST, PUT, PATCH or DELETE) and evaluates the M1 contract.
- `options.prepare({scope, signal, probe})` starts the local app and fixtures with the provided scope, returns a target and an actual dependency-start wait function. The setup signal is aborted on setup timeout/failure.
- `scope.listen(handler)` owns a server on an ephemeral 127.0.0.1 port and returns a scoped, opaque target. No existing user process or real service is stopped.
- `scope.request(target, path?, {probe?, expectedStatus?, onResponse?, method?, headers?, body?, upload?})` starts an actual local request, optionally instrumenting its observed lifecycle. No shared connection pool or redirect following. Only targets issued by that same scope are accepted.
- `stalledUpstream(scope, probe, phase)` provides a single-occurrence fixture. In pre-headers mode it stalls before headers; stream mode sends a real 200 and initial chunk; SSE sends a real data-bearing event then stalls; upload observes actual partial bytes before completing its start barrier. It independently observes server-side finish or abnormal response close and releases its active-operation token. The fixture models only its own synthetic operation. `release()` completes it normally for the positive control.
- Async handlers and `onResponse` callbacks must return their promises. Scope cleanup waits for those promises after closing sockets; a late rejection fails cleanup, and a callback that never settles hits the contract cleanup timeout. Work not returned by the callback remains the caller’s responsibility.
- `scope.after(ms, callback)` schedules a synchronous owned timer (async callback returns fail scope verification) cleared on teardown. `scope.resources()` reports owned server, server socket, client exchange and timer counts. `scope.close()` is idempotent and waits for owned closure.
- The optional `options.cleanup(signal)` handles caller-owned resources alongside scope teardown. It runs even on setup failure, separately bounded by the original contract's cleanup timeout. It must respect its signal; arbitrary blocked code cannot be forcibly terminated by this library.

## Real transport example

~~~ts
import { defineContract, runHttpContract, stalledUpstream } from 'cancel-contract';

const contract = defineContract({
  action: 'disconnect',
  withinMs: 500,
  barriers: ['upstream'],
  operations: [{
    id: 'upstream',
    policy: 'should-cancel',
    capabilities: ['started','cancelled','completed','failed','released'],
    required: ['released']
  }]
});

const result = await runHttpContract(contract, {
  phase: 'pre-headers',
  async prepare({ scope, probe }) {
    const upstream = await stalledUpstream(scope, probe('upstream'));
    const target = await scope.listen((_req, res) => {
      const hop = scope.request(upstream.target, '/work', {
        onResponse(response) {
          if (!res.destroyed) {
            res.writeHead(response.statusCode ?? 502);
            response.pipe(res);
          }
        }
      });
      res.once('close', () => {
        if (!res.writableFinished) hop.abort();
      });
    });
    return {
      target,
      waitForStarted: signal => upstream.waitForStarted(signal)
    };
  }
});

if (result.status !== 'PASS') throw new Error(result.status);
~~~

This example tests the upstream operation independently of the outgoing request's own state. See fixtures/apps/proxy.mjs for additional proxy-hop evidence and both correct and intentionally broken variants. Application-provided probes must genuinely observe their declared signals. To test an arbitrary framework, use an actual integration adapter, not a fake probe.

## Actions and preconditions

| Action | Trigger | Independently observed client outcome |
|---|---|---|
| disconnect | After start barriers and correct phase, destroy the actual client request/response/socket | abnormal termination and owned exchange closed |
| client-deadline | Wait an abortable caller-declared duration (default 25ms) after barrier/phase, then destroy the real connection | same closure evidence, distinct action label |
| server-deadline | Application's armServerDeadline hook schedules its own timeout and marks the actual source just before cancellation | complete response with exact HTTP 504 and released exchange |
| connected | Mark the connected control, finish staged upload when applicable, then invoke the app's complete hook | full response with expected 2xx (default 200) and released exchange |

For pre-headers, the client must not have received headers at the trigger. For stream, actual response headers of the expected status and at least one received chunk are required, not just a server-side write. For SSE, headers must be text/event-stream and a complete data-bearing event must arrive. For upload, the client must still hold unsent remainder bytes with no response headers, and the independent partial-receipt callback must confirm the body is incomplete at setup and immediately before the action. Server-deadline is pre-headers only (cannot switch an already-sent streaming 200 to 504). A wrong streaming status is an infrastructure failure. Client deadline delay must be shorter than actionTimeoutMs.

The prepared wait function must await real start, with a barrier timeout shorter than setupTimeoutMs (default half the setup bound). The outer core checks the actual recorded starts again before action. Missing barrier/phase, early normal termination or wrong trigger phase is INVALID_SCENARIO; unexpected early HTTP failure or setup/action errors/timeouts are INFRA_FAILURE. Server hook which never marks its source times out. Duplicate action markers are invalid. Timers schedule actual deadline scenarios, not guesses for when work started.

## Evidence, isolation and limitations

The adapter appends a reserved operation **httpClient** (last ordinal) to the contract, with required start, terminal signal and released. At most 63 user operations are permitted in an HTTP contract. The internal probe cannot be obtained from prepare. The client must actually terminate as expected; wrong status and premature end cannot masquerade as propagation. The transport result adds phase, clientOperation ordinal, statusCode, chunksSeen and owned cleanupResources. No URL, request header names/values, response bodies, request payloads or raw errors are recorded.

Scope binds exclusively to 127.0.0.1, port 0. Strict options and prepared scenario data are snapshotted; typoed fields/accessor properties are rejected. Async complete and armServerDeadline hooks are awaited within the action bound. Per-scope limits: 64 servers, 256 accepted sockets, 256 concurrent exchanges, 256 timers. It rejects forged or foreign-scope targets and absolute/protocol-relative/control-character/fragment paths before networking; only local origin-form paths (max 2048 characters) are allowed. It never follows redirects, never uses a shared agent, never kills arbitrary processes. This is a constrained harness, not a sandbox for caller-written JavaScript. Do not supply production or untrusted application code.

Unexpected escaped handler, response-callback and fixture probe exceptions fail scope verification without exposing raw errors. Scope timer callbacks must be synchronous; a thenable return fails closed. The evaluator waits the full observation window and seals evidence before cleanup. The fixtures report server-side synthetic operation cancellation based on incomplete response close versus finish, not provider computation, billing, database cancellation or all process handles. Real external resources require explicit independently validated probes. No arbitrary remote target, automatic framework adapters or socket-pooling claims are made by this HTTP/1.1 harness. M3 added assertHttpContract, Node and Express examples, Vitest verification and a configured/static-validated CI matrix. See docs/DEVELOPER-GUIDE.md and docs/COMPATIBILITY.md.


### Request safety and payload limits

Both advanced runHttpContract and scope.request accept method, headers and body. GET remains the default. POST, PUT, PATCH and DELETE support bounded text or Uint8Array payloads. Header maps accept string values only, reject getters and duplicates case-insensitively, allow at most 32 entries / 8 KiB, and cannot override host, content-length, transfer-encoding, connection or other reserved framing or hop-by-hop fields. The harness calculates payload framing itself. Body is at most 64 KiB and is mutually exclusive with upload. Binary inputs are copied, and request config is isolated across test phases.

In upload phase, supply upload: {first, rest} rather than body. Both chunks must be non-empty, total at most 64 KiB. The first is written and rest held until action. Prepared scenarios must supply both waitForStarted and waitForUpload; the latter is called during setup and immediately before action, so it must observe genuine partial receipt and ensure the request remains incomplete. For the synthetic fixture, waitForUpload is implemented using actual incoming request data and completion state. It is not enough to observe the client calling write. A connected action completes the body first, then runs the complete hook; a disconnect or deadline closes the unfinished request. The fixture does not require or attempt to stream a real file from disk.

The SSE trigger checks a data-bearing event terminated by a blank line, supporting CRLF, CR and LF line endings and UTF-8 split across chunks. Comments/heartbeats, incomplete events and wrong media type cannot satisfy it. Inspection is bounded to the first 64 KiB; large streams without an event in that bound cannot be verified. Only the observed transport's lifecycle is proven. No provider-generation or billing claim follows.
