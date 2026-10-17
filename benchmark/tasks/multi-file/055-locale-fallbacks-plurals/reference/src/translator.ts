import { Catalogs, type Message } from './catalog.js';
import { coverageOf, coverageTable, type Coverage } from './coverage.js';
import { I18nError } from './errors.js';
import { render, type Params } from './format.js';
import { languageOf, normalizeLocale } from './locale.js';
import { MissingReporter } from './missing.js';

export interface TranslatorOptions {
  readonly defaultLocale: string;
  /** Locale to the locales to try after it, in order. */
  readonly fallbacks?: Readonly<Record<string, readonly string[]>>;
}

/** The entry point: catalogs, lookups and reports. */
export class Translator {
  readonly catalogs = new Catalogs();
  readonly missing = new MissingReporter();
  readonly defaultLocale: string;
  private readonly fallbacks = new Map<string, string[]>();

  constructor(options: TranslatorOptions) {
    this.defaultLocale = normalizeLocale(options.defaultLocale);
    for (const [locale, fallbacks] of Object.entries(options.fallbacks ?? {})) {
      const tag = normalizeLocale(locale);
      const list = fallbacks.map(normalizeLocale);
      if (list.includes(tag)) {
        throw new I18nError('invalid_fallback', `${tag} cannot fall back to itself`);
      }
      this.fallbacks.set(tag, list);
    }
  }

  load(locale: string, messages: Readonly<Record<string, string>>): void {
    this.catalogs.load(locale, messages);
  }

  /**
   * The locales a lookup tries, in order: the locale, each of its fallbacks visited the same way, its language
   * when it has a region, and last the default locale. A locale already in the chain is skipped.
   */
  chain(locale: string): string[] {
    const chain: string[] = [];
    const visit = (tag: string): void => {
      if (chain.includes(tag)) {
        return;
      }
      chain.push(tag);
      for (const next of this.fallbacks.get(tag) ?? []) {
        visit(next);
      }
      const language = languageOf(tag);
      if (language !== tag) {
        visit(language);
      }
    };
    visit(normalizeLocale(locale));
    if (!chain.includes(this.defaultLocale)) {
      chain.push(this.defaultLocale);
    }
    return chain;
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
    const tag = normalizeLocale(locale);
    return coverageOf(this.catalogs, tag, this.defaultLocale, this.chain(tag));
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
