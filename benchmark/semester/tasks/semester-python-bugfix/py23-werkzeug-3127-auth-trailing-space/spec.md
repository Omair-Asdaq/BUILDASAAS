# werkzeug 3127 — WWW-Authenticate with no parameters has a trailing space

Issue 3127 in pallets/werkzeug (https://github.com/pallets/werkzeug/issues/3127), fixed by merged PR #3129.

`WWWAuthenticate.to_header()` built every value except a token as `f"{self.type.title()} {dump}"`. With
an empty parameter mapping the dump is the empty string, so a challenge such as `WWWAuthenticate("bearer")`
serialised as `"Bearer "` — the trailing space is a different header value to `Bearer` and was rejected by
a strict client. The fix returns the bare, title-cased scheme when there are no parameters.

Repair the extracted class. The harness above it is not part of the fix.
