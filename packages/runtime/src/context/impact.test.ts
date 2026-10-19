import { describe, expect, it } from 'vitest';

import {
  buildImportGraph,
  estimateImpact,
  exportedNames,
  importSpecifiers,
  resolveSpecifier,
  seedFiles,
} from './impact.js';

/** A small multi-module repository: a route, the service it calls, the store under it, and tests. */
const REPO = new Map<string, string>([
  ['README.md', '# Invoices\nNever delete an invoice; void it.'],
  ['package.json', '{"type":"module"}'],
  [
    'src/routes/invoices.ts',
    "import { voidInvoice } from '../services/invoice-service.js';\nexport const route = voidInvoice;\n",
  ],
  [
    'src/services/invoice-service.ts',
    "import { InvoiceStore } from '../store/invoice-store';\nexport function voidInvoice(id: string) { return InvoiceStore.mark(id); }\nexport const listInvoices = () => [];\n",
  ],
  [
    'src/store/invoice-store.ts',
    'export class InvoiceStore { static mark(id: string) { return id; } }\n',
  ],
  ['src/unrelated/clock.ts', 'export const now = () => 0;\n'],
  [
    'test/invoice-service.test.ts',
    "import { voidInvoice } from '../src/services/invoice-service.js';\n",
  ],
  ['test/clock.test.ts', "import { now } from '../src/unrelated/clock';\n"],
]);

describe('the import graph', () => {
  it('finds static, dynamic, re-export and require specifiers', () => {
    expect(
      importSpecifiers(
        "import a from './a';\nexport { b } from \"./b\";\nconst c = await import('./c');\nconst d = require('./d');\nimport './side-effect';\nimport x from 'react';",
      ).sort(),
    ).toEqual(['./a', './b', './c', './d', './side-effect', 'react']);
  });

  it('resolves a TypeScript ESM .js import to the .ts beside it, and ignores packages and the root’s parent', () => {
    const files = new Set(['src/a.ts', 'src/lib/index.ts']);
    expect(resolveSpecifier('src/b.ts', './a.js', files)).toBe('src/a.ts');
    expect(resolveSpecifier('src/b.ts', './lib', files)).toBe('src/lib/index.ts');
    expect(resolveSpecifier('src/b.ts', 'react', files)).toBeNull();
    expect(resolveSpecifier('src/b.ts', '../../outside', files)).toBeNull();
  });

  it('records each edge both ways', () => {
    const graph = buildImportGraph(REPO);
    expect([...(graph.imports.get('src/routes/invoices.ts') ?? [])]).toEqual([
      'src/services/invoice-service.ts',
    ]);
    expect([...(graph.importers.get('src/services/invoice-service.ts') ?? [])].sort()).toEqual([
      'src/routes/invoices.ts',
      'test/invoice-service.test.ts',
    ]);
  });
});

describe('exported names', () => {
  it('reads declarations, export lists and CommonJS', () => {
    expect(
      exportedNames(
        'export async function load() {}\nexport class Store {}\nexport type Row = {};\nexport { a as alias, b };\nmodule.exports = { fromCjs: 1 };\nexports.single = 2;',
      ).sort(),
    ).toEqual(['Row', 'Store', 'alias', 'b', 'fromCjs', 'load', 'single']);
  });
});

describe('seeds and impact', () => {
  it('scores what the text points at: a planned file above a named one above a mentioned export', () => {
    const seeds = seedFiles({
      spec: 'Make voidInvoice refuse an invoice that is already paid.',
      plan: { filesToChange: ['src/store/invoice-store.ts'] },
      files: REPO,
    });
    // The route only imports voidInvoice; it is reached as a neighbour, never as a seed.
    expect(seeds.map((seed) => seed.path)).toEqual([
      'src/store/invoice-store.ts',
      'src/services/invoice-service.ts',
    ]);
    expect(seeds[1]?.reasons).toContain('mentions voidInvoice');
  });

  it('ignores a three-letter export and a generic file stem', () => {
    const files = new Map([
      ['src/index.ts', 'export const add = 1;'],
      ['src/utils.ts', 'export const x = 1;'],
    ]);
    expect(seedFiles({ spec: 'Add an index of utils to the page.', files })).toEqual([]);
  });

  it('reaches one hop out, both ways, and the tests of what it reaches', () => {
    const seeds = seedFiles({ spec: 'Change voidInvoice in invoice-service.ts.', files: REPO });
    const impact = estimateImpact(REPO, seeds);
    expect(impact.seeds.map((seed) => seed.path)).toEqual(['src/services/invoice-service.ts']);
    expect(impact.neighbours).toEqual(['src/routes/invoices.ts', 'src/store/invoice-store.ts']);
    expect(impact.tests).toEqual(['test/invoice-service.test.ts']);
    expect(impact.files).not.toContain('src/unrelated/clock.ts');
    expect(impact.interfacesTouched).toBe(1);
    expect(impact.lines).toBeGreaterThan(0);
  });
});
