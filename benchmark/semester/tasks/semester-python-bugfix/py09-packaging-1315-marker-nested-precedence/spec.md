# packaging 1315 — nested marker groups and string precedence

`str(Marker(...))` must keep the parentheses of a nested group. The acceptance parses the
marker from the upstream regression, reparses its string form, and compares `evaluate` over
three environments where the original and a precedence-broken rendering disagree.
