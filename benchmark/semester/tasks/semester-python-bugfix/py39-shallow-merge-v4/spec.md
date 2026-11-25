# a configuration merge drops nested keys

The project reports: `merge(base, override)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: python-poetry/poetry at `3cc663a738522c90dc2b50fcadc74e39ada4b73a` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
