# a code validator matches a prefix instead of the whole value

The project reports: `is_valid_code(code)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: python-attrs/attrs at `319c53cc178afe980362c1bd59d8109019e344bd` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
