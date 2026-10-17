# i18n

Our translation library.

## Modules

- `src/locale.ts` — locale tags: `pt-BR`, normalised from `PT_br`.
- `src/parse.ts` — the message syntax, parsed to parts.
- `src/plural.ts` — plural categories.
- `src/numbers.ts` — numbers formatted per language.
- `src/format.ts` — rendering parsed messages with parameters.
- `src/catalog.ts` — catalogs of messages per locale.
- `src/missing.ts` — what was missing, and what a fallback served.
- `src/coverage.ts` — how much of the default catalog each locale translates.
- `src/pseudo.ts` — pseudo-localisation, for finding untranslated or truncated text.
- `src/translator.ts` — `Translator`, the entry point.

## Rules

- A message is text with parameters `{name}` and plurals
  `{count, plural, =0 {none} one {# item} other {# items}}`. A plural needs an `other` branch, and `#` in a
  branch is the count. Branches are chosen by exact `=N` first, then the count's plural category, then
  `other`.
- Plural categories: every language follows English rules for now (`one` for 1, `other` otherwise), and a
  catalog may use only the categories of its language.
- Keys look like `checkout.title`. Loading a catalog checks every message first and stores none if any is
  invalid.
- A lookup tries the locale, then the default locale. The first that has the key serves it, and the message
  is formatted with the plural rules and number format of the locale that served it. A key no locale has is
  returned as it is and counted in `missingReport()`. A lookup served by another locale is counted in
  `fallbackReport()`.
- Refusals throw `I18nError` with a stable `code`.

## Tests

`npm test` runs `src/i18n.test.ts`.
