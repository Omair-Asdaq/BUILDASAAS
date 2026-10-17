import { Catalogs, type Message } from './catalog.js';
import { coverageOf, coverageTable, type Coverage } from './coverage.js';
import { render, type Params } from './format.js';
import { normalizeLocale } from './locale.js';
import { MissingReporter } from './missing.js';

export interface TranslatorOptions {
  readonly defaultLocale: string;
}

/** The entry point: catalogs, lookups and reports. */
export class Translator {
  readonly catalogs = new Catalogs();
  readonly missing = new MissingReporter();
  readonly defaultLocale: string;

  constructor(options: TranslatorOptions) {
    this.defaultLocale = normalizeLocale(options.defaultLocale);
  }

  load(locale: string, messages: Readonly<Record<string, string>>): void {
    this.catalogs.load(locale, messages);
  }

  /** The locales a lookup tries, in order: the locale itself, then the default locale. */
  chain(locale: string): string[] {
    const tag = normalizeLocale(locale);
    return tag === this.defaultLocale ? [tag] : [tag, this.defaultLocale];
  }

  /** The first locale of the chain that has the key, and its message; undefined when none has it. */
  resolve(locale: string, key: string): { locale: string; message: Message } | undefined {
    for (const candidate of this.chain(locale)) {
      const message = this.catalogs.get(candidate, key);
      if (message !== undefined) {
        return { locale: candidate, message };
      }
    }
    return undefined;
  }

  /** The message for `key`, formatted as the locale that served it; the key itself when no locale has it. */
  t(locale: string, key: string, params: Params = {}): string {
    const tag = normalizeLocale(locale);
    const found = this.resolve(tag, key);
    if (found === undefined) {
      this.missing.missing(tag, key);
      return key;
    }
    if (found.locale !== tag) {
      this.missing.fallback(tag, key, found.locale);
    }
    return render(found.message.parts, found.locale, params);
  }

  coverage(locale: string): Coverage {
    return coverageOf(this.catalogs, normalizeLocale(locale), this.defaultLocale);
  }

  /** Every locale but the default, one line each. */
  coverageReport(): string {
    return coverageTable(
      this.catalogs
        .locales()
        .filter((locale) => locale !== this.defaultLocale)
        .map((locale) => this.coverage(locale)),
    );
  }
}
