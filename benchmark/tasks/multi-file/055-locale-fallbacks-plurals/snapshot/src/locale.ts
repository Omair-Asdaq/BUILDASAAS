import { I18nError } from './errors.js';

const TAG = /^([a-zA-Z]{2,3})(?:[-_]([a-zA-Z]{2}|\d{3}))?$/;

/** `pt-BR` from `PT_br`: a language in lowercase and an optional region in uppercase (or three digits). */
export function normalizeLocale(locale: string): string {
  const match = TAG.exec(locale.trim());
  if (match === null) {
    throw new I18nError('invalid_locale', `'${locale}' is not a locale like en or pt-BR`);
  }
  const [, language, region] = match;
  return region === undefined ? language.toLowerCase() : `${language.toLowerCase()}-${region.toUpperCase()}`;
}

/** `pt` for `pt-BR`. */
export function languageOf(locale: string): string {
  return normalizeLocale(locale).split('-')[0];
}

/** `BR` for `pt-BR`; null without a region. */
export function regionOf(locale: string): string | null {
  const [, region] = normalizeLocale(locale).split('-');
  return region ?? null;
}
