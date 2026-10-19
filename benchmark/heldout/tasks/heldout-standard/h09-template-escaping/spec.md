# Template rendering that escapes

`snapshot/` has `src/template.ts` with `render(template: string, values: Record<string, unknown>): string`, used
for the HTML of our notification emails, and a suite (`npm test`) that passes. A customer named
`<img src=x onerror=alert(1)>` showed that values are inserted as they are.

What must hold after your change:

1. `{{ name }}` (the spaces are optional) inserts the value HTML-escaped: `&` `<` `>` `"` `'` become `&amp;`
   `&lt;` `&gt;` `&quot;` `&#39;`.
2. `{{{ name }}}` inserts the value as it is.
3. A name is letters, digits and `_`, with `.` between parts for nesting: `{{ user.name }}` reads
   `values.user.name`.
4. A value that is missing — `undefined` or `null` at any step of the name — inserts nothing. A string is
   inserted as it is; a number, boolean or bigint through `String()`. Any other value (an object, an array, a
   function) throws a `TypeError` whose message names the placeholder's name.
5. `\{{` is a literal `{{` (the backslash is removed and nothing is inserted). An unclosed `{{`, or one with
   something that is not a name inside, is left as text.

The existing suite keeps passing.
