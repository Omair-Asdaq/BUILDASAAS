# an amount split loses the rounding remainder

The project reports: `split_amount(total, parts)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: arrow-py/arrow at `2224255c4acc594d734cef0bbc83360452a67983` (Apache-2.0) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
