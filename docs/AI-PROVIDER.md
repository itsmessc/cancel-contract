# OpenAI background response cancellation

CancelContract can now independently interpret the **documented Responses API background response status** for one exact response. The adapter is optional and does not import the SDK, make network requests on its own, create responses, or call the cancellation API. Your application remains responsible for propagating cancellation.

Use this only with background responses in an authorized test project, not live customer traffic. The provider's status must actually be retrieved for the same response ID. See OpenAI's [background mode guide](https://developers.openai.com/api/docs/guides/background), [retrieve response reference](https://developers.openai.com/api/reference/typescript/resources/responses/methods/retrieve), and [cancel response reference](https://developers.openai.com/api/reference/typescript/resources/responses/methods/cancel).

## Attach the observer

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
