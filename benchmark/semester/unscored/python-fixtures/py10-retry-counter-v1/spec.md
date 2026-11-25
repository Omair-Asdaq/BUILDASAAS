# a retry budget runs one attempt short

The project reports: `attempts(max_retries)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: django/django at `f14af5a88472ca10e2e94b37d6c17ee48cbdeb4d` (BSD-3-Clause) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
