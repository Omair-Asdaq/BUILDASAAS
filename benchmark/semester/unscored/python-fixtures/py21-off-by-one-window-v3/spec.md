# a pagination window drops its last item

The project reports: `page_slice(items, page, size)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: pallets/flask at `49943b5a94413a530761350f04e896f76e8d620e` (BSD-3-Clause) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
