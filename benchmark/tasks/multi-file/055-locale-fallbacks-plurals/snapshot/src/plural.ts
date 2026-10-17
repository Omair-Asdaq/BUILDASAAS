export const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'] as const;
export type PluralCategory = (typeof CATEGORIES)[number];

export function isCategory(text: string): text is PluralCategory {
  return (CATEGORIES as readonly string[]).includes(text);
}

/** The categories a locale's messages may use. Every language follows English rules for now. */
export function categoriesOf(locale: string): readonly PluralCategory[] {
  return locale === '' ? [] : ['one', 'other'];
}

/** The plural category of a count. Every language follows English rules for now: `one` for 1. */
export function pluralCategory(locale: string, count: number): PluralCategory {
  return locale !== '' && count === 1 ? 'one' : 'other';
}
