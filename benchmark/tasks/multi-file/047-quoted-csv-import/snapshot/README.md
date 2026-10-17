# contacts-import

The CRM's contact importer. `importCsv(text, store)` reads a CSV file into the contact store and returns a
report; `renderReport` and `errorsToCsv` turn the report into what the user sees and downloads.

## Modules

- `src/csv.ts` — splits the text into rows and fields.
- `src/schema.ts` — the columns we import, and how a header names them.
- `src/normalize.ts` — how each value is cleaned.
- `src/validate.ts` — what makes a row acceptable.
- `src/dedupe.ts` — the same email twice in one file.
- `src/contacts.ts` — the contact store and how an import merges into it.
- `src/importer.ts` — `importCsv`, which ties it together.
- `src/report.ts` — the summary and the error download.

## The format

- The first non-blank row is the header. Header names are matched without regard to case, spaces or
  underscores, and through aliases (`E-mail`, `Surname`, `Organisation`, ...). An `email` column is required;
  other unknown columns are ignored.
- Every row must have as many fields as the header. Blank lines are skipped, and a UTF-8 byte order mark is
  ignored.
- A row's line number is its line in the file; the header is line 1.
- The same email twice in one file: the first row wins, and the later one is reported as a duplicate.

## Merging

Contacts are keyed by email (lowercased). An imported non-empty value replaces the stored one, an empty value
keeps it, and tags are added to the ones the contact already has.

## Tests

`npm test` runs `src/import.test.ts`.
