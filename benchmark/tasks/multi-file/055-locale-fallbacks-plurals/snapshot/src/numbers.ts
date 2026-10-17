import { languageOf } from './locale.js';

interface Separators {
  readonly group: string;
  readonly decimal: string;
}

const SEPARATORS: Readonly<Record<string, Separators>> = {
  en: { group: ',', decimal: '.' },
  de: { group: '.', decimal: ',' },
  nl: { group: '.', decimal: ',' },
  pt: { group: '.', decimal: ',' },
  fr: { group: ' ', decimal: ',' },
  ru: { group: ' ', decimal: ',' },
  pl: { group: ' ', decimal: ',' },
  ar: { group: ',', decimal: '.' },
  ja: { group: ',', decimal: '.' },
};

/** A language's separators; English ones for a language not listed. */
export function separatorsOf(locale: string): Separators {
  return SEPARATORS[languageOf(locale)] ?? SEPARATORS['en'];
}

/** `1,234,567.5` in English, `1.234.567,5` in German: groups of three, and the fraction as given. */
export function formatNumber(locale: string, value: number): string {
  if (!Number.isFinite(value)) {
    return String(value);
  }
  const { group, decimal } = separatorsOf(locale);
  const [whole, fraction] = String(Math.abs(value)).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return `${value < 0 ? '-' : ''}${grouped}${fraction === undefined ? '' : `${decimal}${fraction}`}`;
}
