import { StockError } from '../errors.js';

/** The GS1 mod-10 check digit for a string of digits (weights 3 and 1 from the right). */
export function checkDigit(digits: string): number {
  if (!/^\d+$/.test(digits)) {
    throw new StockError('invalid_input', `'${digits}' is not digits`);
  }
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    const digit = Number(digits[digits.length - 1 - index]);
    sum += index % 2 === 0 ? digit * 3 : digit;
  }
  return (10 - (sum % 10)) % 10;
}

export function isValidGs1(code: string): boolean {
  return /^\d{2,}$/.test(code) && checkDigit(code.slice(0, -1)) === Number(code[code.length - 1]);
}

/** An 18-digit SSCC: extension digit, company prefix, serial reference, check digit. */
export function sscc(extension: number, companyPrefix: string, serial: number): string {
  if (!Number.isInteger(extension) || extension < 0 || extension > 9 || !/^\d{7,10}$/.test(companyPrefix)) {
    throw new StockError('invalid_input', 'an SSCC needs an extension digit and a 7 to 10 digit company prefix');
  }
  const width = 16 - companyPrefix.length;
  const reference = String(serial);
  if (!Number.isInteger(serial) || serial < 0 || reference.length > width) {
    throw new StockError('invalid_input', `the serial reference has at most ${width} digits`);
  }
  const body = `${extension}${companyPrefix}${reference.padStart(width, '0')}`;
  return `${body}${checkDigit(body)}`;
}

/** A shipping label's human-readable lines: `(00)` SSCC, `(02)` content, `(37)` count, `(10)` lot, `(17)` expiry YYMMDD. */
export function labelLines(input: { sscc: string; gtin?: string; count?: number; lot?: string; expiry?: string }): string[] {
  const lines = [`(00) ${input.sscc}`];
  if (input.gtin !== undefined) {
    lines.push(`(02) ${input.gtin}`);
  }
  if (input.count !== undefined) {
    lines.push(`(37) ${input.count}`);
  }
  if (input.lot !== undefined) {
    lines.push(`(10) ${input.lot}`);
  }
  if (input.expiry !== undefined) {
    lines.push(`(17) ${input.expiry.slice(2, 4)}${input.expiry.slice(5, 7)}${input.expiry.slice(8, 10)}`);
  }
  return lines;
}
