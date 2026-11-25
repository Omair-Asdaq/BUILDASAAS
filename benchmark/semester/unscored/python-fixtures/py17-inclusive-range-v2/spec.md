# an inclusive range counts one item too few

The project reports: `count_between(start, end)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: aio-libs/aiohttp at `0373445ec5b36e50f754830fed36d25cb6d3a544` (Apache-2.0) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
