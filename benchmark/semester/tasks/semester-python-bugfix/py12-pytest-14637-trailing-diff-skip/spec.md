# pytest 14637 — trailing diff skipping

When the first characters differ, the trailing-skip branch must still detect and remove the
identical tail. The acceptance checks the upstream `x`/`y` + 50 `z` case (a skip line appears
and the 50-character run is not printed) and that leading skipping still works.
