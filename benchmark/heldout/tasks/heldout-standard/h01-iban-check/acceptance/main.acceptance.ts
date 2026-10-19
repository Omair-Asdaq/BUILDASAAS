// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { isValidIban, normalizeIban } from '../snapshot/src/iban.js';

const VALID = [
  'DE89 3704 0044 0532 0130 00',
  'GB82 WEST 1234 5698 7654 32',
  'FR14 2004 1010 0505 0001 3M02 606',
  'NL91 ABNA 0417 1643 00',
  'BE68 5390 0754 7034',
  'NO93 8601 1117 947',
  'CH93 0076 2011 6238 5295 7',
  'ES91 2100 0418 4502 0005 1332',
  'IT60 X054 2811 1010 0000 0123 456',
  'PK36 SCBL 0000 0011 2345 6702',
];

describe('IBANs', () => {
  it('normalises by removing spaces and upper-casing, and nothing else', () => {
    expect(normalizeIban(' gb82 west 1234 5698 7654 32 ')).toBe('GB82WEST12345698765432');
    expect(normalizeIban('de89-37')).toBe('DE89-37');
  });

  it('accepts a valid IBAN of every listed country, written with or without spaces, in any case', () => {
    for (const iban of VALID) {
      expect(isValidIban(iban)).toBe(true);
      expect(isValidIban(iban.replace(/ /g, ''))).toBe(true);
      expect(isValidIban(iban.toLowerCase())).toBe(true);
    }
  });

  it('refuses a wrong check, a wrong length, an unknown country and a foreign character', () => {
    expect(isValidIban('DE89370400440532013001')).toBe(false);
    expect(isValidIban('GB82WEST1234569876543')).toBe(false);
    expect(isValidIban('GB82WEST123456987654321')).toBe(false);
    expect(isValidIban('XX89370400440532013000')).toBe(false);
    expect(isValidIban('DE89 3704 0044 0532 0130 0!')).toBe(false);
    expect(isValidIban('DE89-3704-0044-0532-0130-00')).toBe(false);
  });

  it('never throws', () => {
    for (const input of ['', 'D', 'DE', '1234', '  ', 'DE8937040044053201300000000000000000000']) {
      expect(isValidIban(input)).toBe(false);
    }
  });
});
