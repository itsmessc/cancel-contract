# OpenAI background response cancellation

CancelContract can now independently interpret the **documented Responses API background response status** for one exact response. The adapter is optional and does not import the SDK, make network requests on its own, create responses, or call the cancellation API. Your application remains responsible for propagating cancellation.

Use this only with background responses in an authorized test project, not live customer traffic. The provider's status must actually be retrieved for the same response ID. See OpenAI's [background mode guide](https://developers.openai.com/api/docs/guides/background), [retrieve response reference](https://developers.openai.com/api/reference/typescript/resources/responses/methods/retrieve), and [cancel response reference](https://developers.openai.com/api/reference/typescript/resources/responses/methods/cancel).

## One-time route tester

Use the convenience wrapper to avoid defining contracts and probes manually. Supply the app's actual factory and a separate provider-status retrieval function:

~~~js
import test from 'node:test';
import { createOpenAIBackgroundCancellationTester } from 'cancel-contract';

const check = createOpenAIBackgroundCancellationTester({
  app: ({ reportResponseId, onCleanup }) =>
    createApp({ reportResponseId, onCleanup }),
  retrieve: (id, signal) => openai.responses.retrieve(id, {}, { signal }),
  withinMs: 5000,
  controlWithinMs: 15000,
});

test('client disconnect cancels the actual background response', () =>
  check('/api/generate'));
~~~

The application calls reportResponseId exactly once after it creates the background response for the actual incoming test request. Its normal path waits for normal completion; its existing disconnect handler is responsible for calling its provider cancellation mechanism. The helper creates fresh local client/server scenarios, waits for provider-reported running state, and performs both natural completion and cancellation checks. It does not fabricate provider completion or cancel the response itself. It rejects duplicate or reused response IDs (the reusable tester retains a bounded set of 4096 distinct IDs, then requires a fresh tester), and fails when the app reports an unrelated work ID during initialization. Register only invocation-owned resources for cleanup with onCleanup. Both phases can incur provider costs when the supplied app actually calls a paid provider; use synthetic local fixtures unless authorized for an owned disposable provider project. Supports pre-headers, stream or SSE phases, full bounded HTTP bodies, client deadlines and explicit observation timeouts. Durable background jobs that deliberately outlive the client should use an explicit completion policy instead.

## Attach the observer (advanced)

In an advanced cancellation contract, declare an operation with capabilities `started`, `cancelled`, `completed`, `failed`, `released`. Declare the cancellation policy but **do not require released** for this particular observer when the provider cannot report resource release. The unavailable release evidence remains visible in the report; a contract requiring it intentionally fails. This is a provider-confirmed response-state check, not proof of usage or billing cessation.

~~~js
import { watchOpenAIBackgroundResponse } from 'cancel-contract';

// Once your actual application has started an owned background response,
// obtain its ID through a test-only application hook.
const observer = watchOpenAIBackgroundResponse(probe('response'), {
  responseId,
  retrieve: (id, signal) => openai.responses.retrieve(id, {}, { signal })
});
await observer.waitForStarted(setupSignal);

// Trigger the real client action through the contract driver only after
// independently observing in_progress. The app's own cancellation path
// must call the provider's supported cancel operation.
// In contract cleanup: await observer.close()
~~~

With runHttpContract, create the observer inside the prepared waitForStarted callback after the app supplies its own response ID, and keep it for the cleanup callback. With runContract, dispatch your disposable client during setup and register the observer once its exact ID is available. Do not use the response ID of a different request or a preexisting completed response. Choose a realistic observation window and retrieval timeout. The default polling interval is 1000 ms, with one retrieval in flight; aggressive polling is not recommended for real services.

| Provider status | Observed operation state |
| --- | --- |
| queued | pending, no start evidence |
| in_progress | running; start barrier |
| cancelled | provider-confirmed cancellation |
| completed | normal completion, forbidden in cancellation contract |
| failed or incomplete | failure, not cancellation |

The observer checks returned identity and background mode, refuses unknown/malformed states, and reports no raw IDs, SDK response bodies, billing data or errors. It never infers release from terminal state. Resource release or provider billing requires separate independent authoritative evidence; a transport close and terminal response status do not establish that no further costs accrued.

Verification uses a synthetic provider-state callback and real contract evaluation, including wrong IDs, missing start, normal completion, failure, unknown status and required release. No external or billed OpenAI requests were run as part of library verification.
