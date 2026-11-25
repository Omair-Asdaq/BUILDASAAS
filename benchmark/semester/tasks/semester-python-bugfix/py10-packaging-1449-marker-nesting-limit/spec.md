# packaging 1449 — the marker parser's nesting limit

Deeply nested parenthesized marker groups must raise `InvalidMarker`. The acceptance checks
201 and 10,000 levels, converting a `RecursionError` or an accepted expression into a real
assertion failure, and checks that 200 levels still parse.
