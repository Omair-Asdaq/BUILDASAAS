# An INI parser

The snapshot is a TypeScript package (`"type": "module"`). Create `src/ini.ts` and export:

    export class IniError extends Error { readonly line: number }
    export function parseIni(text: string): Record<string, Record<string, string>>

The rules the acceptance suite checks, exactly:

1. Lines are separated by `\n` or `\r\n`. A line's leading and trailing whitespace is ignored. A blank line, and a
   line whose first character is `;` or `#`, is a comment.
2. `[name]` starts a section; the name is trimmed and must not be empty. A key before any section header belongs
   to the section `""`. A header that appears again continues the same section.
3. The result has a section for every header, even one with no keys, and has `""` only when some key comes
   before the first header.
4. `key = value`: the first `=` separates them; both are trimmed; the key must not be empty. A repeated key in a
   section keeps the last value.
5. A value that starts with `"` is quoted: it ends at the next `"` not escaped by a backslash; inside, `\"` is
   `"` and `\\` is `\`; anything but whitespace after the closing quote, or no closing quote, is an error. An
   unquoted value is taken as it is (a `;` or `#` inside it is part of it).
6. Any other line throws an `IniError` whose `line` is the 1-based number of the offending line.
