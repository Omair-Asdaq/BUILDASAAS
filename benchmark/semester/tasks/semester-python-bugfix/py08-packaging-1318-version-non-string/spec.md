# packaging 1318 — the version parser's error contract

`Version` must raise `InvalidVersion` for any value it cannot parse, including non-strings and
bytes. The acceptance checks `None`, an int, bytes, a list and a bare object; invalid strings;
and that valid versions still parse.
