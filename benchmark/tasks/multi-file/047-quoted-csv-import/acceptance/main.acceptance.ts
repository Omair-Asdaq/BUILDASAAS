// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { ContactStore } from '../snapshot/src/contacts.js';
import { parseCsv } from '../snapshot/src/csv.js';
import { importCsv } from '../snapshot/src/importer.js';
import { contactsToCsv } from '../snapshot/src/export.js';
import { errorsToCsv, renderReport } from '../snapshot/src/report.js';

function file(...lines: string[]): string {
  return lines.join('\n');
}

function notesOf(store: ContactStore, email: string): unknown {
  return (store.get(email) as unknown as { notes?: unknown } | undefined)?.notes;
}

describe('quoted fields', () => {
  it('keep commas and doubled quotes inside the value', () => {
    const store = new ContactStore();
    const report = importCsv(
      file('email,first_name,company', 'ana@acme.io,"Ana ""Nana""","Doe, Jane & Co"', '"ben@acme.io",Ben,Plain'),
      store,
    );
    expect(report).toMatchObject({ rows: 2, created: 2, skipped: 0, errors: [] });
    expect(store.get('ana@acme.io')).toMatchObject({ firstName: 'Ana "Nana"', company: 'Doe, Jane & Co' });
    expect(store.get('ben@acme.io')).toMatchObject({ firstName: 'Ben', company: 'Plain' });
  });

  it('keep line breaks, as \\n whatever the file uses', () => {
    expect(parseCsv('email,notes\r\nana@acme.io,"first line\r\nsecond, line"\r\nben@acme.io,x\r\n')).toEqual([
      { line: 1, fields: ['email', 'notes'] },
      { line: 2, fields: ['ana@acme.io', 'first line\nsecond, line'] },
      { line: 4, fields: ['ben@acme.io', 'x'] },
    ]);
  });

  it('leave a quote inside an unquoted field as it is', () => {
    expect(parseCsv('email,company\nana@acme.io,5" screens\n')).toEqual([
      { line: 1, fields: ['email', 'company'] },
      { line: 2, fields: ['ana@acme.io', '5" screens'] },
    ]);
  });

  it('may be empty', () => {
    expect(parseCsv('a,b,c\n"",x,""\n')[1]?.fields).toEqual(['', 'x', '']);
  });
});

describe('line numbers', () => {
  it('name the line each row starts on, after fields that span lines', () => {
    const report = importCsv(
      file(
        'email,notes,phone',
        'ana@acme.io,"met at the fair',
        'call back in May',
        'wants a demo",5550100',
        '',
        'bad-email,"two',
        'lines",5550101',
        'ben@acme.io,,12',
        'ana@acme.io,again,5550102',
      ),
      new ContactStore(),
    );
    expect(report.errors).toEqual([
      { line: 6, column: 'email', message: "'bad-email' is not an email address" },
      { line: 8, column: 'phone', message: "'12' is not a phone number" },
      { line: 9, column: 'email', message: 'duplicate of line 2' },
    ]);
    expect(report).toMatchObject({ rows: 4, created: 1, skipped: 3 });
  });
});

describe('a malformed quote', () => {
  it('with text after it skips its row and reading carries on', () => {
    const store = new ContactStore();
    const report = importCsv(file('email,company', 'ana@acme.io,"Acme"Inc', 'ben@acme.io,Beta'), store);
    expect(report.errors).toEqual([{ line: 2, column: null, message: 'text after a closing quote' }]);
    expect(report).toMatchObject({ rows: 2, created: 1, skipped: 1 });
    expect(store.get('ana@acme.io')).toBeUndefined();
    expect(store.get('ben@acme.io')?.company).toBe('Beta');
  });

  it('that is never closed stops the import at its row', () => {
    const store = new ContactStore();
    const report = importCsv(
      file('email,company', 'ana@acme.io,Acme', '', 'ben@acme.io,"Beta', 'cy@acme.io,Gamma', 'dee@acme.io,Delta'),
      store,
    );
    expect(report.errors).toEqual([{ line: 4, column: null, message: 'unterminated quoted field' }]);
    expect(store.all().map((contact) => contact.email)).toEqual(['ana@acme.io']);
  });
});

describe('the notes column', () => {
  it('is imported under any of its names, with line breaks kept and the ends trimmed', () => {
    for (const heading of ['notes', 'Note', 'COMMENTS', ' notes ']) {
      const store = new ContactStore();
      importCsv(`email,${heading}\nana@acme.io,"  met at the fair\r\n  wants a demo  "\n`, store);
      expect(notesOf(store, 'ana@acme.io')).toBe('met at the fair\n  wants a demo');
    }
  });

  it('merges like every other field', () => {
    const store = new ContactStore();
    importCsv(file('email,company', 'ana@acme.io,Acme'), store);
    expect(notesOf(store, 'ana@acme.io')).toBe('');
    expect(importCsv(file('email,notes', 'ana@acme.io,first'), store)).toMatchObject({ updated: 1 });
    expect(importCsv(file('email,notes', 'ana@acme.io,'), store)).toMatchObject({ unchanged: 1 });
    expect(notesOf(store, 'ana@acme.io')).toBe('first');
    expect(importCsv(file('email,notes', 'ana@acme.io,"second, better"'), store)).toMatchObject({ updated: 1 });
    expect(notesOf(store, 'ana@acme.io')).toBe('second, better');
  });
});

describe('the error download', () => {
  it('quotes what needs quoting, and reads back exactly', () => {
    const report = importCsv(
      file('email,phone', '"Doe, Jane",5550100', '"say ""hi""@x",5550100', '"multi', 'line",5550100', 'ok@acme.io,123'),
      new ContactStore(),
    );
    const download = errorsToCsv(report);
    expect(download.split('\n')[0]).toBe('line,column,message');
    expect(download).toContain(`2,email,"'doe, jane' is not an email address"`);
    expect(download).toContain(`3,email,"'say ""hi""@x' is not an email address"`);
    expect(download).toContain(`6,phone,'123' is not a phone number`);
    expect(parseCsv(download).map((row) => row.fields)).toEqual([
      ['line', 'column', 'message'],
      ['2', 'email', "'doe, jane' is not an email address"],
      ['3', 'email', `'say "hi"@x' is not an email address`],
      ['4', 'email', "'multi\nline' is not an email address"],
      ['6', 'phone', "'123' is not a phone number"],
    ]);
  });
});

describe('the contact export', () => {
  it('quotes what needs quoting, carries the notes, and imports back to the same contacts', () => {
    const store = new ContactStore();
    importCsv(
      file(
        'email,first_name,company,tags,notes',
        'ana@acme.io,"Ana ""Nana""","Doe, Jane & Co",vip;lead,"line one',
        'line two"',
        'ben@acme.io,Ben,Plain,,',
      ),
      store,
    );
    const exported = contactsToCsv(store.all());
    expect(exported.split('\n')[0]).toBe('email,first_name,last_name,phone,company,tags,notes');
    expect(exported).toContain('ana@acme.io,"Ana ""Nana""",,,"Doe, Jane & Co",lead;vip,"line one\nline two"');
    expect(exported).toContain('ben@acme.io,Ben,,,Plain,,');
    const copy = new ContactStore();
    expect(importCsv(exported, copy)).toMatchObject({ created: 2, skipped: 0 });
    expect(copy.all()).toEqual(store.all());
  });
});

describe('what already held still holds', () => {
  it('maps headers, checks field counts and keeps the first of a duplicate', () => {
    const store = new ContactStore();
    const report = importCsv(
      file('E-Mail,Surname,Organisation,Shoe Size', 'ana@acme.io,Lima,Acme,40', 'ben@acme.io,Bo', 'ANA@acme.io,Other,Other,41'),
      store,
    );
    expect(report.errors).toEqual([
      { line: 3, column: null, message: 'expected 4 fields but found 2' },
      { line: 4, column: 'email', message: 'duplicate of line 2' },
    ]);
    expect(store.get('ana@acme.io')).toMatchObject({ lastName: 'Lima', company: 'Acme' });
    expect(renderReport(report).split('\n')[0]).toBe('Imported 3 rows: 1 created, 0 updated, 0 unchanged, 2 skipped');
  });

  it('reads plain files and blank lines as before', () => {
    expect(parseCsv('﻿email,company\r\nana@acme.io,Acme\r\n\r\nben@acme.io,Acme\r\n')).toEqual([
      { line: 1, fields: ['email', 'company'] },
      { line: 2, fields: ['ana@acme.io', 'Acme'] },
      { line: 4, fields: ['ben@acme.io', 'Acme'] },
    ]);
  });
});
