# Plurals per language, and fallback chains between locales

`snapshot/` is our translation library: message catalogs per locale, a message syntax with parameters and
plurals, number formatting, a `Translator` that looks messages up, and reports of missing messages and
coverage. It has its own suite (`npm test`), and its README describes the rules.

Two things stop us from shipping Russian, Polish and Arabic, and Brazilian Portuguese is served English far too
often:

- every language uses English plural rules, so a Russian catalog with a `few` branch is refused;
- a locale falls back straight to the default locale: `pt-BR` never tries `pt-PT` or `pt`, and `de-AT` never
  tries `de`.

What must hold after your change:

1. Plural categories per language, decided by the locale's language (`ru-RU` follows `ru`). In the table, `n`
   is the count's absolute value:

   | Languages | Categories | Rule for a whole number `n` |
   |---|---|---|
   | en, de, nl, es, it, sv, and any language not listed | one, other | one: `n` is 1 |
   | fr, pt | one, other | one: `n` is 0 or 1 |
   | ru, uk | one, few, many, other | one: `n%10` is 1 and `n%100` is not 11; few: `n%10` is 2–4 and `n%100` is not 12–14; many: any other whole number |
   | pl | one, few, many, other | one: `n` is 1; few: as for ru; many: any other whole number |
   | ar | zero, one, two, few, many, other | zero: 0; one: 1; two: 2; few: `n%100` is 3–10; many: `n%100` is 11–99; other: the rest |
   | ja, zh, ko | other | always other |

   - A count that is not a whole number is `other` in every language.
   - `pluralCategory(locale, count)` and `categoriesOf(locale)` (in that order of categories) follow the
     table.
   - A catalog's plural branches may use only its language's categories; any other is refused with
     `invalid_message` when it is loaded. `=N` branches are allowed everywhere.
2. `Translator` takes an optional `fallbacks` option, for example
   `{ 'pt-BR': ['pt-PT'], nb: ['no', 'da'] }`. `chain(locale)` is built by visiting the locale and adding
   each locale visited to the chain. Visiting a locale that is already in the chain does nothing. Visiting a
   locale means, in order:
   - add it to the chain;
   - visit each of its fallbacks, in order;
   - if it has a region, visit its language alone (`de-AT` → `de`).

   The default locale comes last, unless it is already in the chain. For example, with the fallbacks above:
   - `chain('pt-BR')` is `['pt-BR', 'pt-PT', 'pt', 'en']`;
   - `chain('nb-NO')` is `['nb-NO', 'nb', 'no', 'da', 'en']`.

   The locales in `fallbacks` are normalised like any other. One that is not a valid locale is refused with
   `invalid_locale`; a locale listed among its own fallbacks, with `invalid_fallback`.
3. `t` looks a key up along the chain, and the first locale that has it serves it. Two things stay as today:
   a message is formatted with the plural rules and number format of the locale that served it, and a lookup
   served by any locale other than the one asked for is recorded in `fallbackReport()` with `servedBy`.
4. `coverage(locale)` gains `viaFallback`: the keys in `untranslated` that some locale of its chain has,
   other than the locale itself and the default locale, sorted. In `coverageReport()`, the line of a locale
   with any such keys ends with `, <n> via fallback`.

Everything else is unchanged, and the existing suite keeps passing.
