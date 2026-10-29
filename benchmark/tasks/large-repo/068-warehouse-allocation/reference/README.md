# stockroom

A warehouse management system kept in memory.

## Model

A SKU is counted in eaches and may come in inner packs and cases (`packs`). Warehouses hold locations
(`zone-aisle-bay-level`, e.g. `A-01-03-2`) of a kind: `pick-face`, `reserve`, `bulk`, `staging`, `dock` or
`quarantine`, picked by the each or by the case, walked in a serpentine sequence. Every receipt is a lot:
the supplier's (with an expiry, for lot-tracked SKUs) or an internal `R`-numbered one. Stock is the
balance of each SKU and lot at each location, kept by applying the movement ledger.

## Orders

Orders have lines in eaches, a priority (1 is the most urgent), an order date, a ship date, and flags for
shipping complete and splitting across warehouses. Allocation reserves stock for an order's lines by rules:
eligible lots only (not held, enough shelf life left for the customer), first-expiry-first-out then
first-in-first-out, whole cases from case-pick locations first, the order's warehouse first and others by
priority when it may split. Batches go by priority; ship-complete orders take all or nothing; stock found
missing releases the lowest-priority reservations on it. Reservations become
pick tasks, picks move stock to staging, and shipping takes it out.
