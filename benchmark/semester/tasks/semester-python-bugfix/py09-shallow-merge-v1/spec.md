# a configuration merge drops nested keys

The project reports: `merge(base, override)` gives the wrong result on an ordinary input.
Reproduce it, fix the implementation in `src/`, and keep the public signature unchanged.

Upstream material: sqlalchemy/sqlalchemy at `9c88919beb770ff0b14deab7e914ff7aaa5c4bd2` (MIT) — the snapshot here is a minimal
authored reproduction of this bug class, not the upstream tree.
