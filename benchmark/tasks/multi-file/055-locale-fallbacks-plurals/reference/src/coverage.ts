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
  /** Of those, the keys a locale of its chain other than itself and the default has, sorted. */
  readonly viaFallback: string[];
}

/**
 * How much of the default locale's catalog a locale's own catalog translates. `chain` is the locales a lookup
 * tries; those other than the locale and the default decide `viaFallback`.
 */
export function coverageOf(catalogs: Catalogs, locale: string, defaultLocale: string, chain: readonly string[] = []): Coverage {
  const keys = catalogs.keys(defaultLocale);
  const untranslated = keys.filter((key) => catalogs.get(locale, key) === undefined);
  const between = chain.filter((candidate) => candidate !== locale && candidate !== defaultLocale);
  const viaFallback = untranslated.filter((key) => between.some((candidate) => catalogs.get(candidate, key) !== undefined));
  const translated = keys.length - untranslated.length;
  return {
    locale,
    total: keys.length,
    translated,
    percent: keys.length === 0 ? 100 : Math.floor((translated / keys.length) * 100),
    untranslated,
    viaFallback,
  };
}

/** `pt-BR    1/4  25%, 1 via fallback`, one line per locale. */
export function coverageTable(rows: readonly Coverage[]): string {
  return rows
    .map((row) => {
      const line = `${row.locale.padEnd(6)} ${`${String(row.translated)}/${String(row.total)}`.padStart(5)} ${`${String(row.percent)}%`.padStart(4)}`;
      return row.viaFallback.length === 0 ? line : `${line}, ${String(row.viaFallback.length)} via fallback`;
    })
    .join('\n');
}
