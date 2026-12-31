# Follow-up adversarial audit: async lifecycle

Based on the previous audit commit d1adca9. The public npm 0.1.0 was
installed separately to reproduce the late-callback problem. No npm release
was changed.

## Reproduced defects and fixes

1. **Late asynchronous callback failures:** A HTTP scope could close successfully
   before a returned response callback or server-handler promise rejected.
   Protocol handlers had the same issue. A real HTTP/2 control returned PASS
   despite a later rejected handler. Scopes now track returned promises,
   close sockets, then drain the promises. Rejections fail cleanup; a
   non-settling callback triggers the contract's cleanup timeout. Unreturned
   background work is not observable and remains the application's responsibility.
2. **Blocked status reads:** A synchronous read could block longer than its
   configured timeout, then return a running status before the timeout timer
   ran. The observer now checks elapsed monotonic time before accepting
   evidence. JavaScript cannot interrupt blocking code, but an overdue result
   is rejected after control returns.

## Verification

- Six new regression checks cover late HTTP and HTTP/2 errors, bounded cleanup,
  overdue reads and callback overload.
- Full Windows source suite: 258 checks; lint, typecheck, pnpm WSS workspace,
  reproducible packing and isolated npm consumer checks passed.
- PostgreSQL 18.3: 15 real tests passed on a disposable instance, then stopped.
- Hosted CI results for the exact commit are in GitHub Actions. No production
  services or paid provider calls were used.
