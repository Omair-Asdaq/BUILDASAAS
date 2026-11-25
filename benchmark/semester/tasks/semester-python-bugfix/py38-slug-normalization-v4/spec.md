# a slug keeps accents and punctuation

The project reports: `slugify(text)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: redis/redis-py at `fccd291c6cea6103a908bfb637089149ee908f32` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
