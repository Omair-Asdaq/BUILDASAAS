# a default list argument is shared across calls

The project reports: `add_tag(tag, tags=[])` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: urllib3/urllib3 at `d9f9b0ad5b99247e06aa9a50b7a5747aa5c2e35d` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
