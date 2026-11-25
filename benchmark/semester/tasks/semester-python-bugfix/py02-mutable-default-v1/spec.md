# a default list argument is shared across calls

The project reports: `add_tag(tag, tags=[])` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: psf/requests at `3c7baaa05ab4aa49cc819ce3a819d260de19c157` (Apache-2.0) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
