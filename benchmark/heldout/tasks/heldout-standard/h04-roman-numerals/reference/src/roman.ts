// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
const VALUES: readonly [number, string][] = [
  [1000, 'M'],
  [900, 'CM'],
  [500, 'D'],
  [400, 'CD'],
  [100, 'C'],
  [90, 'XC'],
  [50, 'L'],
  [40, 'XL'],
  [10, 'X'],
  [9, 'IX'],
  [5, 'V'],
  [4, 'IV'],
  [1, 'I'],
];

export function toRoman(n: number): string {
  if (!Number.isInteger(n) || n < 1 || n > 3999) {
    throw new RangeError(`a Roman numeral covers 1 to 3999 (got ${String(n)})`);
  }
  let out = '';
  let rest = n;
  for (const [value, symbol] of VALUES) {
    while (rest >= value) {
      out += symbol;
      rest -= value;
    }
  }
  return out;
}

export function fromRoman(text: string): number {
  if (!/^[MDCLXVI]+$/.test(text)) {
    throw new SyntaxError(`not a Roman numeral: "${text}"`);
  }
  let total = 0;
  let index = 0;
  while (index < text.length) {
    const pair = VALUES.find(([, symbol]) => symbol.length === 2 && text.startsWith(symbol, index));
    if (pair !== undefined) {
      total += pair[0];
      index += 2;
      continue;
    }
    const single = VALUES.find(([, symbol]) => symbol === text[index]);
    total += single === undefined ? 0 : single[0];
    index += 1;
  }
  if (total < 1 || total > 3999 || toRoman(total) !== text) {
    throw new SyntaxError(`not the canonical form of a Roman numeral: "${text}"`);
  }
  return total;
}
