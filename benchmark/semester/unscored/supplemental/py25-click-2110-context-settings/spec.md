# click 2110 — CliRunner.invoke cannot pass a `color` context setting

Issue 2110 in pallets/click (https://github.com/pallets/click/issues/2110), fixed by merged PR #3896.

`CliRunner.invoke()` forwarded every unknown keyword to `cli.main(**extra)`, but a handful of names are
parameters of `invoke()` itself — `color` among them. A caller therefore could not ask for the *context's*
colour through `invoke()` at all. The fix adds an explicit `context_settings` parameter whose items are
forwarded after `extra`, so they reach the context, override the command's own settings for that
invocation only, and collide with `extra` exactly like a keyword argument passed twice.

Repair the extracted package. The whole `src/click` tree is copied verbatim at each revision.
