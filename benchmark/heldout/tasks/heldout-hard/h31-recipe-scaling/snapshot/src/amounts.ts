const FRACTIONS: readonly [number, string][] = [
  [1 / 4, '¼'],
  [1 / 3, '⅓'],
  [1 / 2, '½'],
  [2 / 3, '⅔'],
  [3 / 4, '¾'],
];

const CLOSE = 0.01;

/** An amount for people: whole numbers as they are, common fractions as fractions, anything else to 2 decimals. */
export function formatAmount(amount: number): string {
  const whole = Math.floor(amount + CLOSE);
  const rest = amount - whole;
  if (Math.abs(rest) < CLOSE) {
    return String(whole);
  }
  const fraction = FRACTIONS.find(([value]) => Math.abs(value - rest) < CLOSE);
  if (fraction !== undefined) {
    return whole === 0 ? fraction[1] : `${String(whole)}${fraction[1]}`;
  }
  return String(Math.round(amount * 100) / 100);
}

/** `"1 1/2"`, `"3/4"`, `"2"` or `"0.5"` as a number; `null` for anything else. */
export function parseAmount(text: string): number | null {
  const match = /^\s*(?:(\d+)\s+)?(\d+)\s*\/\s*(\d+)\s*$/.exec(text);
  if (match !== null) {
    const denominator = Number(match[3]);
    return denominator === 0 ? null : Number(match[1] ?? 0) + Number(match[2]) / denominator;
  }
  const value = Number(text.trim());
  return text.trim() === '' || !Number.isFinite(value) ? null : value;
}
