# Router rules

Rules files configuration D routes by (`LIVE_ROUTER_RULES=<file>`). A file is read whole and checked
(`parseRouterRules`); a missing or malformed field is refused, never defaulted.

| File | Version | For |
|---|---|---|
| `router-0-dev.json` | `router@0-dev` | development runs on the **dev split** only |

`router@0-dev` is provisional: its thresholds were set by hand on 2026-10-19 for the first dev runs of D on
free models, before any D run existed. It is never the router of a held-out comparison. `router@1` — the router
the held-out run uses — is written only after every held-out task is committed (`benchmark/heldout/README.md`).
h24–h32 were not yet written when this file was; that ordering is stated here because the same author writes
both.
