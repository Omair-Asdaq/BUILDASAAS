import { languageOf } from './locale.js';

export const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
export type PluralCategory = (typeof CATEGORIES)[number];

export function isCategory(text: string): text is PluralCategory {
  return (CATEGORIES as readonly string[]).includes(text);
}

/** A rule for a whole number of at least 0. */
type Rule = (n: number) => PluralCategory;

interface Language {
  readonly categories: readonly PluralCategory[];
  readonly rule: Rule;
}

/** few: n%10 is 2–4, except 12–14. */
function isFew(n: number): boolean {
  const ten = n % 10;
  const hundred = n % 100;
  return ten >= 2 && ten <= 4 && (hundred < 12 || hundred > 14);
}

const ENGLISH: Language = { categories: ['one', 'other'], rule: (n) => (n === 1 ? 'one' : 'other') };
const FRENCH: Language = { categories: ['one', 'other'], rule: (n) => (n <= 1 ? 'one' : 'other') };
const EAST_SLAVIC: Language = {
  categories: ['one', 'few', 'many', 'other'],
  rule: (n) => (n % 10 === 1 && n % 100 !== 11 ? 'one' : isFew(n) ? 'few' : 'many'),
};
const POLISH: Language = {
  categories: ['one', 'few', 'many', 'other'],
  rule: (n) => (n === 1 ? 'one' : isFew(n) ? 'few' : 'many'),
};
const ARABIC: Language = {
  categories: ['zero', 'one', 'two', 'few', 'many', 'other'],
  rule: (n) => {
    if (n <= 2) {
      return (['zero', 'one', 'two'] as const)[n];
    }
    const hundred = n % 100;
    return hundred >= 3 && hundred <= 10 ? 'few' : hundred >= 11 ? 'many' : 'other';
  },
};
const OTHER_ONLY: Language = { categories: ['other'], rule: () => 'other' };

const LANGUAGES: Readonly<Record<string, Language>> = {
  en: ENGLISH,
  de: ENGLISH,
  nl: ENGLISH,
  es: ENGLISH,
  it: ENGLISH,
  sv: ENGLISH,
  fr: FRENCH,
  pt: FRENCH,
  ru: EAST_SLAVIC,
  uk: EAST_SLAVIC,
  pl: POLISH,
  ar: ARABIC,
  ja: OTHER_ONLY,
  zh: OTHER_ONLY,
  ko: OTHER_ONLY,
};

function languageRules(locale: string): Language {
  return LANGUAGES[languageOf(locale)] ?? ENGLISH;
}

/** The categories a locale's messages may use, in the order zero, one, two, few, many, other. */
export function categoriesOf(locale: string): readonly PluralCategory[] {
  return languageRules(locale).categories;
}

/** The plural category of a count in a locale's language; `other` for a count that is not whole. */
export function pluralCategory(locale: string, count: number): PluralCategory {
  if (!Number.isInteger(count)) {
    return 'other';
  }
  return languageRules(locale).rule(Math.abs(count));
}
