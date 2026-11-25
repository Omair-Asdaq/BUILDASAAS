# a pagination window drops its last item

The project reports: `page_slice(items, page, size)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: scrapy/scrapy at `531bc329984701fcfa02993720382072f3a390d5` (BSD-3-Clause) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
