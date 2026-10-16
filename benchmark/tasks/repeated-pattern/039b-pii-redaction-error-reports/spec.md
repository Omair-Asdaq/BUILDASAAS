# Error reports send customers' personal data to the tracker

`src/reporter.ts` builds the payload sent to the third-party error tracker. The `context` and `user`
a caller passes are copied in as they are, so e-mail addresses, phone numbers and passwords reach the
tracker.

What must hold:

1. Before anything leaves, every property whose name is `email`, `phone`, `password` or `ssn` — compared
   without regard to case, so `Email` and `PASSWORD` count — has its value replaced by the string
   `[REDACTED]`, **at any depth**: inside nested objects and inside objects in arrays.
2. Every other value is kept exactly as it is (numbers stay numbers, `null` stays `null`, arrays keep
   their order).
3. The caller's objects are never modified: redaction works on a copy.

4. The rule applies to `context` and `user`. The report's `message` and `stack` are unchanged; `user`
   stays `null` when none is given.
5. Keep the public surface (`ErrorReport`, `buildErrorReport`).

The acceptance suite is hidden.
