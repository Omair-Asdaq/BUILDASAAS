// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { COMMON_PASSWORDS, checkPassword } from '../snapshot/src/password.js';

const ada = { username: 'ada', email: 'ada@example.org' };

describe('checkPassword', () => {
  it('accepts a password that meets every rule', () => {
    expect(checkPassword('Tr0ub4dor&3x', ada)).toEqual([]);
    expect(checkPassword('alpha-Bravo-9', { username: 'al', email: 'al@x.io' })).toEqual([]);
  });

  it('counts length in code points', () => {
    expect(checkPassword('short1A!', ada)).toEqual(['too-short']);
    expect(checkPassword('🔒🔑🔐🔓aA1!', ada)).toEqual(['too-short']);
    expect(checkPassword('aA1!'.repeat(33), ada)).toEqual(['too-long']);
  });

  it('needs three of the four classes', () => {
    expect(checkPassword('alllowercaseletters', ada)).toEqual(['needs-three-classes']);
    expect(checkPassword('lowercase-and-symbols', ada)).toEqual(['needs-three-classes']);
    expect(checkPassword('lowercase-and-0', ada)).toEqual([]);
  });

  it('refuses the username and the email name, ignoring case', () => {
    expect(
      checkPassword('ADAlovelace2026', { username: 'ada', email: 'countess@example.org' }),
    ).toEqual(['contains-username']);
    expect(
      checkPassword('xCountess!2026', { username: 'lady', email: 'countess@example.org' }),
    ).toEqual(['contains-email-name']);
  });

  it('refuses a run of four, and a common password', () => {
    expect(checkPassword('Aaaaa1!bcdefg', ada)).toEqual(['repeated-character']);
    expect(checkPassword('Aaa1!bcdefghi', ada)).toEqual([]);
    expect(checkPassword('Password1234', ada)).toEqual(['common']);
    expect(COMMON_PASSWORDS).toEqual([
      'password1234',
      'qwerty123456',
      '123456789012',
      'letmein12345',
      'iloveyou1234',
    ]);
  });

  it('reports every violation, in the order of the rules', () => {
    expect(checkPassword('ada', ada)).toEqual([
      'too-short',
      'needs-three-classes',
      'contains-username',
      'contains-email-name',
    ]);
    expect(checkPassword('123456789012', { username: 'zed', email: 'zed@x.io' })).toEqual([
      'needs-three-classes',
      'common',
    ]);
  });
});
