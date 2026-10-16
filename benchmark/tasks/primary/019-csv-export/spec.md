# CSV export

The snapshot is a TypeScript package (`"type": "module"`). Create `src/csv.ts` and export:

    export function toCsv(
      rows: ReadonlyArray<Record<string, string | number | null | undefined>>,
      columns: readonly string[],
    ): string

The rules:

1. `columns` must not be empty, or a `RangeError` whose message names `columns` is thrown.
2. The first line is the column names joined by `,`. Then one line per row, its values in the order of
   `columns`. A missing, `null` or `undefined` value is an empty field; a number is written with
   `String(n)`.
3. A field that contains `,`, `"`, a carriage return or a line feed is wrapped in double quotes, with
   every `"` inside it doubled.
4. Formula injection: a **string** value that starts with `=`, `+`, `-` or `@` gets a single quote `'`
   put in front of it first (then rule 3 applies to the result). Numbers are never changed this way.
5. Lines are joined by `\r\n`, and the output ends with `\r\n` after the last line.
