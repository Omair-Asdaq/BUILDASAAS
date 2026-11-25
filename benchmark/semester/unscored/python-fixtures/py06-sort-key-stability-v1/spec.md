# ranking loses the declared tie-break order

The project reports: `rank(scores)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: encode/httpx at `7cff5f79bc78649bbcd3fd9aa7a74c86e0f63016` (BSD-3-Clause) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
