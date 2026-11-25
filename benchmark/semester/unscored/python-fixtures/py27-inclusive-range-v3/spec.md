# an inclusive range counts one item too few

The project reports: `count_between(start, end)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: tiangolo/fastapi at `05e6df7e906c3decba377c37548019973f40bf15` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
