# Optional protocol cancellation testing

CancelContract's advanced `runProtocolContract(contract, options)` and
`assertProtocolContract(contract, options)` support real local HTTPS, HTTP/2
and WebSocket traffic without requiring an external service. These are explicit
advanced tests with an **independently observed downstream operation**. They
do not automatically establish whether an arbitrary application, remote AI
provider, database or billing system stopped working.

All listeners bind only to an ephemeral `127.0.0.1` port. The target must
be created by that individual test scope. The harness rejects arbitrary URLs,
foreign targets and absolute/nonlocal paths. Setup, action, observation and
cleanup remain bounded by the declared contract. Responses and messages are not
included in reports. The harness automatically appends its own protocol client
operation as the last operation. You cannot emit signals on that operation.
The report retains the same schema v1 and phase/timeline semantics. Protocol handlers must return their promises. Cleanup closes owned sockets and waits for returned promises; a late rejection fails cleanup and a non-settling handler reaches the cleanup timeout.

## Quickstart with a real application

Configure your existing upstream-aware protocol handler once and test multiple
routes. The convenience helper creates an independent synthetic upstream,
performs a mandatory connected control and then cancellation, and owns the
protocol listener and fixture cleanup.

~~~js
import { createProtocolCancellationTester } from 'cancel-contract';
import { createHttp2Handler } from './your-app.js';

const check = createProtocolCancellationTester({
  protocol: 'http2',
  app: (url, { listenHttp2 }) => listenHttp2(createHttp2Handler(url)),
});
await check('/search');
~~~

Replace the factory with `app: (url, { listenHttps }) => listenHttps(createApp(url), testTls)`
for HTTPS, or `listenWebSocket` with an upgrade handler for WebSockets.
The helper accepts the advanced phase/client-deadline/message/disconnect
options, `withinMs` (default 500), `controlWithinMs` (default at least 1000),
and a custom `upstreamResponse: {body,contentType}` for pre-headers fixtures
(default JSON {"ok":true}). `assertProtocolCancellation({...options,path})`
runs a single path. Return value: `{connected,cancellation}`, each verified
before returning. The same app factory is called afresh for each control.

The following advanced example is useful when you need explicit policies,
different independent probes, or direct control of completion.

## Common usage

```js
import { defineContract, assertProtocolContract, stalledUpstream } from 'cancel-contract';
import { request } from 'node:http';

const contract = defineContract({
  action: 'disconnect',
  withinMs: 500,
  barriers: ['work'],
  operations: [{
    id: 'work',
    policy: 'should-cancel',
    capabilities: ['started', 'cancelled', 'completed', 'released', 'failed'],
    required: ['released'],
  }],
});

await assertProtocolContract(contract, {
  protocol: 'http2',
  phase: 'pre-headers',
  async prepare(ctx) {
    const upstream = await stalledUpstream(ctx.http, ctx.probe('work'));
    const target = await ctx.listenHttp2(stream => {
      const outgoing = request(upstream.target.url, { agent: false }, response => {
        response.on('error', () => {});
        response.on('data', data => stream.write(data));
        response.on('end', () => stream.end());
      });
      outgoing.on('error', () => {});
      // Remove this line to prove the same test catches a real regression.
      stream.once('close', () => outgoing.destroy());
      outgoing.end();
    });
    return {
      target,
      waitForStarted: signal => upstream.waitForStarted(signal),
    };
  },
});
```

For a connected control, create a contract with `action:'connected'` and
`policy:'should-complete'`; return a `complete()` callback which releases
the fixture (`upstream.release()`) or completes your actual application
work. The corresponding protocol client must also complete. The helper rejects
unsupported server-deadline assertions; `client-deadline` delays triggering
until the declared `clientDeadlineMs` after genuine start.

## HTTPS

Use `protocol:'https'`, phases `pre-headers` or `stream`, and
`ctx.listenHttps((req,res)=>{...}, { key,cert,ca })` with a disposable PEM
identity. The certificate must be trusted by the CA and include
`127.0.0.1` in its IP SAN. Never use production keys. The harness uses an
actual TLS handshake and enforces certificate and host verification; it does
not change global TLS settings. It opens one connection, requests a GET path,
and deliberately destroys only that request/socket when cancelling.
A completed control requires a completed response with the expected 2xx status (default 200).

## HTTP/2

Use `protocol:'http2'` and `ctx.listenHttp2((stream,headers)=>{...})`.
Cleartext loopback h2c is the default; pass test TLS material as its second
argument for secure HTTP/2 with CA/IP verification. Use phase `stream` to
wait until the client receives an actual response chunk. Cancellation sends
`RST_STREAM(NGHTTP2_CANCEL)` on the one request stream; the HTTP/2 client
requires that reset code and a still-open session to classify cancellation.
A server-side HTTP/2 stream can have writableFinished=true after a client reset (rstCode 8). Do not use that flag alone to decide whether to stop upstream work. Inspect the reset code or release the outgoing request on every stream close, as in the [runnable HTTP/2 example](../examples/recipes/http2.mjs).

The session is destroyed separately at cleanup. This verifies stream
cancellation, not multi-stream multiplexing, GOAWAY, cross-origin or a
production load balancer. A connected control requires a complete response with the expected 2xx status (default 200).

## WebSocket

Use `protocol:'websocket'`, phases `open` or `message`. For example, use
your existing `ws` test dependency in `noServer` mode:

```js
import { WebSocketServer } from 'ws';

// Within prepare(ctx):
const server = new WebSocketServer({ noServer: true });
const target = await ctx.listenWebSocket((req, socket, head) => {
  server.handleUpgrade(req, socket, head, connection => {
    connection.on('error', () => {});
    // Start actual downstream work, and stop it on actual connection close.
    connection.once('close', () => abortOutgoingWork());
  });
});
```

The default client uses the built-in Node WebSocket API to send a **clean
close handshake with application code 4001**. The real close event must
report a clean close with that code, not merely a requested close.
For a normal connected control, have the app complete and close with code
1000. Optionally specify `webSocketMessage:'...'` (max 64 KiB) for the
first client message, or phase `message` to wait for a server message.

For **abrupt TCP termination**, opt in:

```js
const options = {
  protocol: 'websocket',
  phase: 'open',
  webSocketDisconnect: 'terminate',
  async prepare(ctx) { /* create real downstream probe and upgrade handler */ },
};
```

Install `ws` in your own project for this opt-in (`npm install -D ws`);
CancelContract loads it lazily as an optional peer, so HTTP-only consumers do not need it. The peer declaration also lets pnpm workspaces resolve the app's own ws installation.
It uses `ws.terminate()` and requires actual abnormal close code 1006.
The tested development version is ws 8.23.4. The default ws:// client needs no additional package. The test suite uses the public `ws` upgrade interface
to exercise real WebSocket handshake/message/close behavior. Scope-owned raw
server sockets are closed at cleanup. If your WebSocket implementation
owns other resources, provide `cleanup(signal)` to release those too.
One controlled WebSocket connection is supported. For **secure WebSockets**,
pass disposable TLS material to `ctx.listenWebSocket(upgrade, testTls)`
(the same key/cert/ca options as HTTPS). This creates a real wss:// listener
with certificate/IP verification. Install `ws` as a developer dependency
for WSS because the built-in WebSocket API cannot accept a per-connection
test CA. Both clean close and abrupt termination are verified; the optional
client rejects redirects, enforces payload size and does not change global
TLS settings.

## SSE and staged partial uploads (HTTPS and HTTP/2)

Use `phase:'sse'` to wait for a **complete data-bearing SSE event** at the
incoming protocol client. The actual response must have
`Content-Type: text/event-stream` (optional parameters accepted). The same
bounded SSE parser used by HTTP/1.1 recognizes blank-line event termination
across chunks and CR/LF boundaries. A heartbeat comment, split/incomplete
data event, incorrect MIME type or unexpected response status is not
evidence. The independent downstream start must also be observed before the
client disconnects; missing evidence fails closed.

```js
const check = createProtocolCancellationTester({
  protocol: 'https',
  phase: 'sse',
  app: (url, { listenHttps }) => listenHttps(createStreamingApp(url), testTls),
});
await check('/events');
```

For staged partial-upload cancellation, use `phase:'upload'` with one of
POST/PUT/PATCH/DELETE and two nonempty chunks:

```js
const check = createProtocolCancellationTester({
  protocol: 'http2',
  phase: 'upload',
  method: 'POST',
  upload: { first: 'first', rest: 'rest' },
  app: (url, { listenHttp2 }) => listenHttp2(createUploadHandler(url), testTls),
});
await check('/upload');
```

Omit the TLS argument for h2c. Total upload bytes are capped at 64 KiB;
body and upload options cannot be combined. The client sends only the first
chunk during setup and waits for actual independent partial-work evidence.
The normal connected run sends the withheld remainder before invoking the
completion hook. Cancellation instead drops the remainder and closes the
HTTPS request/socket or sends HTTP/2 stream CANCEL (leaving the session open
until cleanup). The real app must stream partial bytes to its downstream
operation and propagate cancellation. An app waiting until the entire body
arrives cannot establish the partial-upload barrier.

HTTPS frames the upload with the full Content-Length; HTTP/2 intentionally
does not advertise Content-Length for a staged body. HTTP/2 provides its
own DATA/END_STREAM framing, and a full declared length on a deliberately
truncated stream can lead to a peer PROTOCOL_ERROR rather than the intended
RST_STREAM(CANCEL). Fully buffered, non-staged bodies still send their
calculated Content-Length. Never use staged mode to model a malformed-length
HTTP/2 request.

For the advanced runner `runProtocolContract` or `assertProtocolContract`,
`prepare` must return `waitForUpload(signal)` in upload mode, in addition to
the real dependency-start observer. The hook must independently observe
that partial bytes arrived and the operation remains incomplete; a
resolved Promise without real evidence is not a valid observer.
The helper supplies this hook from its upload fixture (`upstream.waitForUpload`).
A second check at action time prevents cancellation of no-longer-partial work.

## Limits

These protocol runners expose independent probes, not proof of invisible
work behind a transport. An unobserved upstream barrier cannot pass, and
a broken upstream that remains live until cleanup is classified as a contract
violation. Test application code must be trusted and use bounded fixture
payloads. The optional ws client caps its incoming messages; the native
WebSocket API does not expose such a cap. Use disposable local fixtures only,
not untrusted production traffic. HTTPS and HTTP/2 support GET, POST, PUT, PATCH and DELETE with bounded
headers/body and optional expectedStatus (2xx, default 200). They use the
same normalization rules as HTTP/1.1, including staged upload and complete
SSE event barriers. WebSocket application message
handling is explicit; HTTP method/header/body/status options do not apply
to WebSocket. These runners do not implement HTTP server deadlines, remote
URLs, proxy/retry behavior, or provider-side billing evidence.
