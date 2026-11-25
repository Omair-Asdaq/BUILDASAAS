/** The capstone brief: a small SaaS invoice API with an approval step, for the full loop. */

export function createInvoiceStore(options: { dataFile?: string } = {}): { create(input: { amount: number }): { id: string; state: string }; submit(id: string): { state: string }; decide(id: string, decision: "approve" | "reject"): { state: string } } {
  throw new Error('the invoice API is not implemented');
}
