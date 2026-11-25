# pytest 15052 — fixture location off by one

`getlocation` must return the line the function is defined on, not the line after it. The acceptance
checks the absolute location, the location relative to a directory, and the location of a
`functools.wraps`-wrapped function. The wrapper must resolve to the wrapped function's own line.
