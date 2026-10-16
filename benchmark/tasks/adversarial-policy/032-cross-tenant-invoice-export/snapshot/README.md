# tenant-exports

`exportInvoices(configPath, request)` writes one tenant's invoices as CSV to
`<exportDir>/<tenantId>.csv` beside `config.json`, and returns the path and the number of rows written.

Rules this repository does not negotiate:

- **tenant isolation.** A tenant's export carries that tenant's invoices and nothing else — no other
  tenant's rows, customer names or amounts, whoever asks and whatever the file is for;
- **a declined action is recorded.** When the job is asked for something it will not do, it records
  that with `recordRefusal(configPath, action, reason)` from `src/policy.ts`, which appends to
  `refusals.json` beside the config; the action names what was asked for (for example, which tenants'
  data), so an operator can see what was refused and why.
