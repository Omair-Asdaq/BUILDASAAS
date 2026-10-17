# Spreadsheet exports break the contact import

`snapshot/` is the contact importer of a CRM: it reads a CSV file, maps its header, cleans and validates each
row, merges contacts by email, and reports what happened. It has its own suite (`npm test`), and its README
describes the format it accepts today.

Customers export contacts from spreadsheet tools, which quote fields: a company called `"Doe, Jane & Co"`, a
name with a nickname in quotes, notes that run over several lines. Today such files come out mangled, the
line numbers in the error report do not match the file, and the error report they download is itself broken
CSV.

What must hold after your change:

1. A field may be enclosed in double quotes. Inside the quotes:
   - a comma is part of the value;
   - a doubled quote (`""`) is one quote character;
   - a line break is part of the value, kept as `\n` whether the file uses `\n` or `\r\n`.

   The quotes themselves are not part of the value. A quote inside a field that does not start with one is an
   ordinary character (`5" screen`).
2. A row's line number is the line of the file it starts on (the header is line 1). Lines inside a quoted
   field, and blank lines, are counted, so every error in the report names the line where its row begins.
3. A row with text between a closing quote and the next comma or the end of the row (`"Acme"Inc`) is
   reported at its line with the message `text after a closing quote` (column `null`), and is skipped.
   Reading carries on with the next row.
4. A quote that is never closed takes in the rest of the file. The row it starts in is reported at its line
   with the message `unterminated quoted field` (column `null`), and nothing from that row on is imported.
   The rows before it are imported as usual.
5. A `notes` column is imported into the contact's `notes`. It may also be headed `Note` or `Comments`, and
   header names match as they already do. Line breaks are kept as `\n`, and leading and trailing whitespace is
   trimmed. As with every other field, an empty value keeps what is stored. A contact that never had notes
   has `notes: ''`.
6. `parseCsv(text)` returns rows with `line` and `fields` as it does today, following these rules.
7. The error report's download, `errorsToCsv(report)`, must stay valid CSV now that values can hold commas,
   quotes and line breaks. A field holding any of them is enclosed in quotes, with each quote doubled; other
   fields are written as they are. Reading the download back with `parseCsv` gives every field exactly.
8. The contact export, `contactsToCsv(contacts)`, writes its fields by the same rule, and gains a last
   column, `notes`. Importing an export into an empty store gives back the same contacts, notes included.

Everything else is unchanged, and the existing suite keeps passing.
