# an amount split loses the rounding remainder

The project reports: `split_amount(total, parts)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: pallets/click at `08b803cf32ceb2ae6a772c62d5da42757a897d44` (BSD-3-Clause) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
