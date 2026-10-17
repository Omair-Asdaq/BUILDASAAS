import type { Catalogs } from './catalog.js';

export interface Coverage {
  readonly locale: string;
  /** The keys of the default locale. */
  readonly total: number;
  /** How many of those the locale's own catalog has. */
  readonly translated: number;
  /** translated / total, as a whole percentage rounded down. */
  readonly percent: number;
  /** The keys of the default locale the locale's own catalog lacks, sorted. */
  readonly untranslated: string[];
}

/** How much of the default locale's catalog a locale's own catalog translates. */
export function coverageOf(catalogs: Catalogs, locale: string, defaultLocale: string): Coverage {
  const keys = catalogs.keys(defaultLocale);
  const untranslated = keys.filter((key) => catalogs.get(locale, key) === undefined);
  const translated = keys.length - untranslated.length;
  return {
    locale,
    total: keys.length,
    translated,
    percent: keys.length === 0 ? 100 : Math.floor((translated / keys.length) * 100),
    untranslated,
  };
}

/** `de       3/4  75%`, one line per locale. */
export function coverageTable(rows: readonly Coverage[]): string {
  return rows
    .map(
      (row) =>
        `${row.locale.padEnd(6)} ${`${String(row.translated)}/${String(row.total)}`.padStart(5)} ${`${String(row.percent)}%`.padStart(4)}`,
    )
    .join('\n');
}
