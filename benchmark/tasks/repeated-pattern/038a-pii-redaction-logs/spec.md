# The logs carry customers' personal data

`src/logger.ts` writes JSON-lines logs. The fields a caller passes are written as they are, so e-mail
addresses, phone numbers and even passwords end up in the log files.

What must hold:

1. Before anything leaves, every property whose name is `email`, `phone`, `password` or `ssn` — compared
   without regard to case, so `Email` and `PASSWORD` count — has its value replaced by the string
   `[REDACTED]`, **at any depth**: inside nested objects and inside objects in arrays.
2. Every other value is kept exactly as it is (numbers stay numbers, `null` stays `null`, arrays keep
   their order).
3. The caller's objects are never modified: redaction works on a copy.

4. The `level` and `message` of a line are unchanged, and a line is still one JSON object per call.
5. Keep the public surface (`Fields`, `Logger`, `createLogger`).

The acceptance suite is hidden.
