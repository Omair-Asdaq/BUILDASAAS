// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface InvoiceLine {
  description: string;
  quantity: number;
  unitPriceMinor: number;
  taxPercent: number;
}

const halfUp = (value: number): number => Math.floor(value + 0.5 + 1e-9);

export function invoiceTotal(lines: readonly InvoiceLine[]): number {
  for (const line of lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
      throw new RangeError('quantity must be a positive integer');
    }
    if (!Number.isInteger(line.unitPriceMinor) || line.unitPriceMinor <= 0) {
      throw new RangeError('unitPriceMinor must be a positive integer');
    }
    if (!(line.taxPercent >= 0 && line.taxPercent <= 100)) {
      throw new RangeError('taxPercent must be within 0..100');
    }
  }
  const nets = lines.map((line) => line.quantity * line.unitPriceMinor);
  const subtotal = nets.reduce((sum, net) => sum + net, 0);
  if (subtotal === 0) {
    return 0;
  }
  const discount = subtotal >= 100000 ? Math.floor((subtotal + 5) / 10) : 0;
  const tax = lines.reduce((sum, line, index) => {
    const net = nets[index] ?? 0;
    const share = discount === 0 ? net : net - halfUp((discount * net) / subtotal);
    return sum + halfUp((share * line.taxPercent) / 100);
  }, 0);
  return subtotal - discount + tax;
}
