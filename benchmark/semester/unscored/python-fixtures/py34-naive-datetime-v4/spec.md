# timestamps with offsets are compared as strings

The project reports: `is_before(left, right)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: marshmallow-code/marshmallow at `fa913ca6063b22f5dd6a7238878baf255d93b30e` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
