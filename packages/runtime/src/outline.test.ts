import { describe, expect, it } from 'vitest';

import { outline, outlinable } from './outline.js';

describe('the outline of a code file', () => {
  it('keeps exported types whole, a function its signature, and the doc comment above each', () => {
    const source = [
      "import { other } from './other.js';",
      '',
      '/** A line of a payslip. */',
      'export interface PayLine {',
      '  readonly code: string;',
      '  readonly amount: number;',
      '}',
      "export type Kind = 'earning' | 'tax';",
      '',
      '// internal',
      'const SECRET_HELPER = 3;',
      '',
      '/**',
      ' * Gross pay for a period.',
      ' */',
      'export function gross(',
      '  lines: readonly PayLine[],',
      '): number {',
      '  const brace = "}{";',
      '  return lines.reduce((total, line) => total + line.amount, 0);',
      '}',
      '',
      'function hidden(): void {}',
      'export const RATE = 1.5;',
      'export const TABLE = {',
      '  a: 1,',
      '};',
    ].join('\n');
    expect(outline(source)).toBe(
      [
        '/** A line of a payslip. */',
        'export interface PayLine {',
        '  readonly code: string;',
        '  readonly amount: number;',
        '}',
        "export type Kind = 'earning' | 'tax';",
        '/**',
        ' * Gross pay for a period.',
        ' */',
        'export function gross(',
        '  lines: readonly PayLine[],',
        '): number {',
        '  // … body not shown',
        '}',
        'export const RATE = 1.5;',
        'export const TABLE = { …',
      ].join('\n'),
    );
  });

  it('keeps a class’s member signatures and leaves out their bodies', () => {
    const source = [
      'export class Ledger {',
      '  private readonly entries = new Map<string, number>();',
      '  constructor(private readonly name: string) {}',
      '  /** Posts an entry. */',
      '  post(id: string, amount: number): void {',
      '    if (amount < 0) {',
      '      throw new Error(`negative ${id}: {${amount}}`);',
      '    }',
      '    this.entries.set(id, amount);',
      '  }',
      '  get total(): number {',
      '    return [...this.entries.values()].reduce((a, b) => a + b, 0);',
      '  }',
      '}',
      'export function after(): void {',
      '  return;',
      '}',
    ].join('\n');
    expect(outline(source)).toBe(
      [
        'export class Ledger {',
        '  private readonly entries = new Map<string, number>();',
        '  constructor(private readonly name: string) {}',
        '  post(id: string, amount: number): void { … }',
        '  get total(): number { … }',
        '}',
        'export function after(): void {',
        '  // … body not shown',
        '}',
      ].join('\n'),
    );
  });

  it('reads past a regular expression holding a quote or a brace, and still divides', () => {
    // Measured: `061`'s `src/results/csv.ts` outlined to nothing, its `/[",\n\r]/` read as a string.
    const source = [
      'function field(value: string): string {',
      '  return /[",\\n]/.test(value) ? "q" + value.replace(/"/g, \'""\') : value;',
      '}',
      'const half = total / 2; const other = 3 / 4;',
      'export function after(): void {',
      '  const re = /[{]/;',
      '}',
    ].join('\n');
    expect(outline(source)).toBe('export function after(): void {\n  // … body not shown\n}');
  });

  it('keeps re-exports, and outlines only code', () => {
    expect(outline("export * from './a.js';\nexport { b, type C } from './b.js';\nconst x = 1;")).toBe(
      "export * from './a.js';\nexport { b, type C } from './b.js';",
    );
    expect(outlinable('src/a.ts')).toBe(true);
    expect(outlinable('src/a.mjs')).toBe(true);
    expect(outlinable('README.md')).toBe(false);
    expect(outlinable('package.json')).toBe(false);
  });
});
