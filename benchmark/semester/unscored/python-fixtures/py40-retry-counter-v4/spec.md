# a retry budget runs one attempt short

The project reports: `attempts(max_retries)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: tox-dev/tox at `da6036b647a1b07c2a7d2eb8bda98780b1683556` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
