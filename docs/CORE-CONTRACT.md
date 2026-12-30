# M1 typed contract core

Status: implemented experimental core, not a released API. M2 has supplied the actual HTTP driver and fixtures; see docs/HTTP-HARNESS.md. Keep the M0 spike separate as independent real-transport evidence.

## Contract declaration

`defineContract(spec: ContractSpec)` provides strict static typing and runtime validation. `parseContract(input: unknown)` is the equivalent for untyped input. Unknown fields, malformed arrays, unknown enums, contradictory signals, duplicate IDs, absent assertion operations and invalid bounds are rejected. Returned contracts are immutable. Each scenario has a fresh ledger. IDs are opaque identifiers (1-64 ASCII letters/digits/underscore/hyphen, starting with a letter), not URL or payload fields. Up to 64 operations and 4,096 timeline entries are supported. Overflow is an infrastructure failure, not silent loss. Time bounds are integer milliseconds in [1, 60,000].

Each operation describes one occurrence of work, with a stable ID, policy and **explicit observation capabilities**. A capability promises that the probe can observe that signal throughout the relevant interval, not that the signal must occur. A probe that loses a capability uses `unavailable(signal)`; a missing required or forbidden signal capability yields MISSING_CAPABILITY. Never claim a signal is observable solely because the client saw AbortError.

| Policy | Required after action | Forbidden after action |
|---|---|---|
| should-cancel | cancelled | completed, failed |
| should-complete | completed | cancelled, failed |
| observe-only | none | none |

Add `required: ['released']` for explicit resource release. It is not implied by cancellation. Additional forbidden signals are supported; contradictory constraints are rejected. Observe-only probes cannot create assertions (but may be explicit start barriers). A connected control uses should-complete, not should-cancel.

Every asserted operation must be an explicit start barrier in this first core. M1 models already-started work, not future concurrent child operation trees. The start must occur before the action by sequence number, even at equal timestamps. A distinct second start for the same operation invalidates the scenario. Already terminated work cannot establish cancellation.

## Driver interface and precise timing

`runContract(contract, driver)` makes one scenario with independent clocks and evidence. The driver implements setup, action and cleanup:
- setup registers probes and waits for actual dependency start; merely starting a request or sleeping is insufficient. Setup returns only once all start barriers have been observed. Missing barrier skips action.
- action records the actual trigger using `ctx.markAction('disconnect' | 'client-deadline' | 'server-deadline' | 'connected')` at the source, immediately before observable downstream consequences. It must match the contract and occur exactly once.
- probes emit named lifecycle events via `ctx.probe(id).emit(signal)` (or `unavailable`). One probe may be reused asynchronously during observation. It returns false after closure.
- the runner observes the **entire** configured interval, even if required signals have arrived early. Events must follow the action sequence and occur at or before action time + withinMs (inclusive). Late required signals cannot rescue a contract. Later forbidden signals are retained only if captured before sealing, but do not violate that bounded assertion.
- cleanup always runs, including setup or action failure, with its own bound and AbortSignal. Evidence is sealed before cleanup, so cleanup-induced cancellation cannot rescue a failed assertion. Original assessment remains available if cleanup also fails.

Each phase callback is raced against its configured timeout and is signalled on timeout/error. JavaScript cannot forcibly stop arbitrary promises, blocked synchronous code or caller-owned processes. Drivers must respect the signal, release owned resources, and take responsibility for actual handle cleanup. The core owns and clears only its phase timers, never unrelated resources. This is not a production cancellation middleware.

`EventLedger` and `evaluate(ledger)` expose a manual deterministic core for adapter/test development. Inject a monotonic clock for tests, use `sealObservation()` only once observations are complete, and `close()` to reject new evidence. A manually evaluated result has cleanup = not-run (not a claim of cleanup). Clock faults and unregistered emitted signals fail closed.

## Example (synthetic core test, not HTTP verification)

~~~ts
import { defineContract, runContract, formatResult } from 'cancel-contract';

const contract = defineContract({
  action: 'disconnect',
  withinMs: 100,
  barriers: ['upstream'],
  operations: [{
    id: 'upstream',
    policy: 'should-cancel',
    capabilities: ['started', 'cancelled', 'completed', 'failed', 'released'],
    required: ['released']
  }]
});

const result = await runContract(contract, {
  setup(ctx) {
    ctx.probe('upstream').emit('started');
  },
  action(ctx) {
    ctx.markAction('disconnect');
    ctx.probe('upstream').emit('cancelled');
    ctx.probe('upstream').emit('released');
  },
  cleanup() {}
});
console.log(formatResult(result));
~~~

The example has deliberately synthetic evidence. For meaningful tests, emit only based on independent actual lifecycle observers, not based on the desired assertion. Do not use client-side rejection alone to assert remote query termination or billing.

## Result schema v1

`status`, original `assessment` with findings, cleanup state/finding, requested action, action/deadline/closed monotonic offsets, operation ordinal/policy, and immutable ordered timeline. Status precedence: cleanup failure wraps original assessment; infrastructure faults precede missing capability; missing capabilities precede invalid scenario; invalid prerequisites/window precede contract violations. A missing required signal within a complete window or forbidden signal observed in the window yields CONTRACT_VIOLATION.

`formatResult(result)` prints a readable timeline, findings, and an expected action/window. `resultJSON(result)` serializes the allowlisted result schema v1. M3 added toReport(result) and JSON Schema validation; M4 exports the schema as cancel-contract/result.schema.json; display timestamps are normalized to 0.001ms, while evaluation uses original precision. Both core-generated reports intentionally contain no raw identifiers, request bodies, URL/query/header values, raw errors or arbitrary metadata. An operation ordinal is its 1-based position in the declaration. The timeline can still disclose timings, event kinds and operation count; share only as appropriate. This is data minimization, not a universal sanitizer for user-generated results.

## Verification and limits

Build and test with supported Node 22 or 24 versions (see docs/COMPATIBILITY.md) and `npm ci --ignore-scripts`, `npm test`, `npm run typecheck`. Strict public declaration checks (positive and negative) are included. Exact verified versions/platforms are recorded under docs/evidence. No runtime dependency, telemetry, network access, global patching or third-party framework required by the core. No remote performance claims. M3 exact local Node/OS compatibility is recorded in docs/COMPATIBILITY.md; hosted CI has not run. M2 integrates this evaluator with real scoped loopback HTTP/1.1 transport. See docs/HTTP-HARNESS.md for the adapter contract and limits.
