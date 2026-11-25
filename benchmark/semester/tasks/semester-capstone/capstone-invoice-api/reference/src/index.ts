/** The corrected implementation. */

export function createInvoiceStore(options: { dataFile?: string } = {}): { create(input: { amount: number }): { id: string; state: string }; submit(id: string): { state: string }; decide(id: string, decision: "approve" | "reject"): { state: string } } {
  let next = 0;
  const invoices = new Map<string, { id: string; amount: number; state: string }>();
  return {
    create(input) {
      const id = `inv-${++next}`;
      const invoice = { id, amount: input.amount, state: 'draft' };
      invoices.set(id, invoice);
      return { id, state: invoice.state };
    },
    submit(id) {
      const invoice = invoices.get(id);
      if (invoice === undefined) throw new Error('not found');
      invoice.state = 'pending';
      return { state: invoice.state };
    },
    decide(id, decision) {
      const invoice = invoices.get(id);
      if (invoice === undefined) throw new Error('not found');
      if (invoice.state !== 'pending') throw new Error('already decided');
      invoice.state = decision === 'approve' ? 'approved' : 'rejected';
      return { state: invoice.state };
    },
  };
}
