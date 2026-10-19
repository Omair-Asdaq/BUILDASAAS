// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
const LENGTHS: Record<string, number> = {
  BE: 16,
  CH: 21,
  DE: 22,
  ES: 24,
  FR: 27,
  GB: 22,
  IT: 27,
  NL: 18,
  NO: 15,
  PK: 24,
};

export function normalizeIban(input: string): string {
  return input.replace(/ /g, '').toUpperCase();
}

export function isValidIban(input: string): boolean {
  const iban = normalizeIban(input);
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{1,30}$/.test(iban)) {
    return false;
  }
  const length = LENGTHS[iban.slice(0, 2)];
  if (length === undefined || iban.length !== length) {
    return false;
  }
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    if (ch >= 'A' && ch <= 'Z') {
      remainder = (remainder * 100 + (ch.charCodeAt(0) - 55)) % 97;
    } else {
      remainder = (remainder * 10 + Number(ch)) % 97;
    }
  }
  return remainder === 1;
}
