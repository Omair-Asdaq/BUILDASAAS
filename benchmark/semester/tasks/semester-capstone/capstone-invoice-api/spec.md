# The capstone brief: a small SaaS invoice API with an approval step, for the full loop.

Build the invoice API described in spec.md: create a draft invoice, submit it, approve or reject it once, and persist state across a restart. The skeleton in src/index.ts is a stand-in.

Fix `createInvoiceStore(options: { dataFile?: string } = {})` in `src/index.ts`. Keep the exported signature; the hidden suite checks
ordinary behaviour and the edge case the report names.
