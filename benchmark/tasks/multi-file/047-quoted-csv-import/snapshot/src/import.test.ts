import { describe, expect, it } from 'vitest';

import { ContactStore } from './contacts.js';
import { parseCsv } from './csv.js';
import { ImportError } from './errors.js';
import { contactsToCsv } from './export.js';
import { ImportHistory } from './history.js';
import { importCsv } from './importer.js';
import { normalizePhone, parseTags } from './normalize.js';
import { previewMapping, unmappedHeaders } from './preview.js';
import { errorsToCsv, renderReport } from './report.js';
import { domainCounts, incomplete, tagCounts } from './stats.js';
import { SuppressionList } from './suppression.js';

function file(...lines: string[]): string {
  return lines.join('\n');
}

describe('parsing', () => {
  it('numbers rows by their line in the file, counting blank lines', () => {
    const rows = parseCsv('﻿email,company\r\nana@acme.io,Acme\r\n\r\nben@acme.io,Acme\r\n');
    expect(rows).toEqual([
      { line: 1, fields: ['email', 'company'] },
      { line: 2, fields: ['ana@acme.io', 'Acme'] },
      { line: 4, fields: ['ben@acme.io', 'Acme'] },
    ]);
  });
});

describe('cleaning', () => {
  it('keeps the digits of a phone number and a leading plus', () => {
    expect(normalizePhone(' +44 (20) 7946-0018 ')).toBe('+442079460018');
    expect(normalizePhone('020 7946 0018')).toBe('02079460018');
  });

  it('splits, lowercases and sorts tags', () => {
    expect(parseTags('VIP; lead;vip;; ')).toEqual(['lead', 'vip']);
  });
});

describe('importing', () => {
  it('maps the header through aliases, whatever the case and spacing', () => {
    const store = new ContactStore();
    const report = importCsv(file('E-Mail,Given Name,SURNAME,Organisation,Favourite Colour', 'Ana@Acme.io, Ana ,Lima,Acme,blue'), store);
    expect(report).toMatchObject({ rows: 1, created: 1, skipped: 0, ignoredColumns: ['Favourite Colour'] });
    expect(store.get('ana@acme.io')).toMatchObject({ email: 'ana@acme.io', firstName: 'Ana', lastName: 'Lima', company: 'Acme' });
  });

  it('refuses a file without an email column, or with a column twice', () => {
    expect(() => importCsv(file('name,company', 'Ana,Acme'), new ContactStore())).toThrow(ImportError);
    expect(() => importCsv(file('email,E-mail', 'a@b.io,a@b.io'), new ContactStore())).toThrow(/twice/);
    expect(() => importCsv('\n\n', new ContactStore())).toThrow(/no header/);
  });

  it('skips a row with the wrong number of fields, naming its line', () => {
    const report = importCsv(file('email,company', 'ana@acme.io,Acme', 'ben@acme.io', 'cy@acme.io,Acme,extra'), new ContactStore());
    expect(report.errors).toEqual([
      { line: 3, column: null, message: 'expected 2 fields but found 1' },
      { line: 4, column: null, message: 'expected 2 fields but found 3' },
    ]);
    expect(report).toMatchObject({ rows: 3, created: 1, skipped: 2 });
  });

  it('reports every problem of a row, by column', () => {
    const report = importCsv(file('email,phone', 'not-an-email,12', ',5550100'), new ContactStore());
    expect(report.errors).toEqual([
      { line: 2, column: 'email', message: "'not-an-email' is not an email address" },
      { line: 2, column: 'phone', message: "'12' is not a phone number" },
      { line: 3, column: 'email', message: 'an email address is required' },
    ]);
  });

  it('keeps the first row of an email that appears twice', () => {
    const store = new ContactStore();
    const report = importCsv(file('email,company', 'ana@acme.io,Acme', 'ANA@acme.io,Other'), store);
    expect(report.errors).toEqual([{ line: 3, column: 'email', message: 'duplicate of line 2' }]);
    expect(store.get('ana@acme.io')?.company).toBe('Acme');
  });

  it('merges into a stored contact: non-empty values replace, tags add up', () => {
    const store = new ContactStore();
    importCsv(file('email,company,phone,tags', 'ana@acme.io,Acme,5550100,lead'), store);
    const report = importCsv(file('email,company,phone,tags', 'ana@acme.io,,5550199,vip'), store);
    expect(report).toMatchObject({ updated: 1 });
    expect(store.get('ana@acme.io')).toMatchObject({ company: 'Acme', phone: '5550199', tags: ['lead', 'vip'] });
    expect(importCsv(file('email,tags', 'ana@acme.io,VIP'), store)).toMatchObject({ unchanged: 1 });
  });

  it('skips an address on the suppression list, naming the reason', () => {
    const store = new ContactStore();
    const suppressed = new SuppressionList();
    suppressed.add('Ben@Acme.io', 'unsubscribed');
    const report = importCsv(file('email', 'ana@acme.io', 'ben@acme.io'), store, { suppressed });
    expect(report.errors).toEqual([{ line: 3, column: 'email', message: 'suppressed: unsubscribed' }]);
    expect(store.all().map((contact) => contact.email)).toEqual(['ana@acme.io']);
  });

  it('changes nothing in a dry run', () => {
    const store = new ContactStore();
    const report = importCsv(file('email', 'ana@acme.io', 'ben@acme.io'), store, { dryRun: true });
    expect(report).toMatchObject({ created: 2 });
    expect(store.all()).toEqual([]);
  });
});

describe('around the import', () => {
  it('exports the store in the format it imports', () => {
    const store = new ContactStore();
    importCsv(file('email,first_name,company,tags', 'ana@acme.io,Ana,Acme,vip;lead', 'ben@beta.io,Ben,,'), store);
    const exported = contactsToCsv(store.all());
    const lines = exported.split('\n');
    expect(lines).toHaveLength(3);
    expect(lines[0]?.startsWith('email,first_name,last_name,phone,company,tags')).toBe(true);
    expect(lines[1]?.startsWith('ana@acme.io,Ana,,,Acme,lead;vip')).toBe(true);
    expect(lines[2]?.startsWith('ben@beta.io,Ben,,,,')).toBe(true);
    const copy = new ContactStore();
    importCsv(exported, copy);
    expect(copy.all()).toEqual(store.all());
  });

  it('previews how each header maps, with a few values', () => {
    const text = file('Email,Shoe Size,Company', 'ana@acme.io,40,', 'ben@beta.io,,Beta', 'cy@acme.io,42,Acme');
    expect(previewMapping(text, 2)).toEqual([
      { header: 'Email', column: 'email', samples: ['ana@acme.io', 'ben@beta.io'] },
      { header: 'Shoe Size', column: null, samples: ['40', '42'] },
      { header: 'Company', column: 'company', samples: ['Beta', 'Acme'] },
    ]);
    expect(unmappedHeaders(text)).toEqual(['Shoe Size']);
  });

  it('counts tags and email domains', () => {
    const store = new ContactStore();
    importCsv(file('email,tags,phone', 'ana@acme.io,vip;lead,5550100', 'ben@beta.io,lead,', 'cy@acme.io,,5550101'), store);
    expect(tagCounts(store.all())).toEqual([
      { key: 'lead', count: 2 },
      { key: 'vip', count: 1 },
    ]);
    expect(domainCounts(store.all())).toEqual([
      { key: 'acme.io', count: 2 },
      { key: 'beta.io', count: 1 },
    ]);
    expect(incomplete(store.all(), ['phone'])).toEqual(['ben@beta.io']);
  });

  it('keeps a history of imports, newest first', () => {
    let now = 0;
    const history = new ImportHistory(() => (now += 10));
    const store = new ContactStore();
    history.add('first.csv', importCsv(file('email', 'ana@acme.io', 'bad'), store));
    history.add('second.csv', importCsv(file('email', 'ben@acme.io'), store));
    expect(history.all().map((record) => [record.fileName, record.at, record.errors])).toEqual([
      ['second.csv', 20, 0],
      ['first.csv', 10, 1],
    ]);
    expect(history.totals()).toEqual({ imports: 2, rows: 3, created: 2, updated: 0, skipped: 1 });
  });
});

describe('the report', () => {
  it('summarises the import and lists each error', () => {
    const report = importCsv(file('email,phone,Shoe Size', 'ana@acme.io,5550100,40', 'bad,5550100,41'), new ContactStore());
    expect(renderReport(report)).toBe(
      [
        'Imported 2 rows: 1 created, 0 updated, 0 unchanged, 1 skipped',
        "  line 3 (email): 'bad' is not an email address",
        'Columns not imported: Shoe Size',
      ].join('\n'),
    );
  });

  it('downloads the errors as CSV', () => {
    const report = importCsv(file('email', 'ana@acme.io', 'nope'), new ContactStore());
    expect(errorsToCsv(report)).toBe(['line,column,message', "3,email,'nope' is not an email address"].join('\n'));
  });
});
