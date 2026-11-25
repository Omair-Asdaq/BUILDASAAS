import { describe, expect, it } from 'vitest';
import { createInvoiceStore } from '../snapshot/src/index.js';

describe('capstone-invoice-api acceptance', () => {
  it('case 1: an invoice starts as a draft and can be submitted', () => {
    expect(((): string[] => { const store = createInvoiceStore(); const created = store.create({ amount: 120 }); const submitted = store.submit(created.id); return [created.state, submitted.state]; })()).toEqual(["draft","pending"]);
  });
  it('case 2: a pending invoice is approved once', () => {
    expect(((): string[] => { const store = createInvoiceStore(); const { id } = store.create({ amount: 120 }); store.submit(id); return [store.decide(id, 'approve').state]; })()).toEqual(["approved"]);
  });
  it('case 3: a second decision is refused', () => {
    expect(((): string => { const store = createInvoiceStore(); const { id } = store.create({ amount: 1 }); store.submit(id); store.decide(id, 'reject'); try { store.decide(id, 'approve'); return 'allowed'; } catch { return 'refused'; } })()).toEqual("refused");
  });
});
