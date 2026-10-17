import { I18nError } from './errors.js';
import { normalizeLocale } from './locale.js';
import { parseMessage, selectorsOf, type Part } from './parse.js';
import { categoriesOf, type PluralCategory } from './plural.js';

export interface Message {
  readonly key: string;
  readonly source: string;
  readonly parts: readonly Part[];
}

const KEY = /^[a-z][a-zA-Z0-9]*(\.[a-z][a-zA-Z0-9]*)+$/;

/** Parses a message for a locale; its plural branches may use only the categories of the locale's language. */
export function compileMessage(locale: string, key: string, source: string): Message {
  if (!KEY.test(key)) {
    throw new I18nError('invalid_key', `'${key}' is not a key like checkout.title`);
  }
  const parts = parseMessage(source);
  const allowed = categoriesOf(locale);
  for (const selector of selectorsOf(parts)) {
    if (!selector.startsWith('=') && !allowed.includes(selector as PluralCategory)) {
      throw new I18nError('invalid_message', `${key}: ${locale} has no plural category '${selector}'`);
    }
  }
  return { key, source, parts };
}

/** Every locale's messages. */
export class Catalogs {
  private readonly catalogs = new Map<string, Map<string, Message>>();

  /** Adds or replaces a locale's messages; every one is checked before any is stored. */
  load(locale: string, messages: Readonly<Record<string, string>>): void {
    const tag = normalizeLocale(locale);
    const compiled = Object.entries(messages).map(([key, source]) => compileMessage(tag, key, source));
    const catalog = this.catalogs.get(tag) ?? new Map<string, Message>();
    for (const message of compiled) {
      catalog.set(message.key, message);
    }
    this.catalogs.set(tag, catalog);
  }

  get(locale: string, key: string): Message | undefined {
    return this.catalogs.get(normalizeLocale(locale))?.get(key);
  }

  /** The locales with a catalog, sorted. */
  locales(): string[] {
    return [...this.catalogs.keys()].sort();
  }

  /** A locale's keys, sorted; none for a locale without a catalog. */
  keys(locale: string): string[] {
    return [...(this.catalogs.get(normalizeLocale(locale))?.keys() ?? [])].sort();
  }
}
