# timestamps with offsets are compared as strings

The project reports: `is_before(left, right)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: pytest-dev/pytest at `02576a56db88956f75a581dfbabce978b62211ca` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
