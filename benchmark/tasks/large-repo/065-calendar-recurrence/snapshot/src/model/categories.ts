import type { CalendarEvent } from './event.js';

export interface CategoryRule {
  readonly category: string;
  readonly color: string;
  /** Words that put an event in the category when its title contains one (ignoring case). */
  readonly keywords: readonly string[];
}

export const DEFAULT_CATEGORIES: readonly CategoryRule[] = [
  { category: 'one-to-one', color: '#7c3aed', keywords: ['1:1', 'one-to-one', 'catch up'] },
  { category: 'interview', color: '#dc2626', keywords: ['interview', 'screen'] },
  { category: 'focus', color: '#059669', keywords: ['focus', 'deep work'] },
  { category: 'social', color: '#d97706', keywords: ['lunch', 'drinks', 'coffee'] },
];

/** The first category whose keywords match the title; `other` (grey) when none does. */
export function categorize(event: Pick<CalendarEvent, 'title'>, rules: readonly CategoryRule[] = DEFAULT_CATEGORIES): { category: string; color: string } {
  const title = event.title.toLowerCase();
  const rule = rules.find((candidate) => candidate.keywords.some((keyword) => title.includes(keyword.toLowerCase())));
  return rule === undefined ? { category: 'other', color: '#6b7280' } : { category: rule.category, color: rule.color };
}

/** How many events fall in each category. */
export function categoryCounts(events: readonly Pick<CalendarEvent, 'title'>[], rules: readonly CategoryRule[] = DEFAULT_CATEGORIES): Record<string, number> {
  const out: Record<string, number> = {};
  for (const event of events) {
    const { category } = categorize(event, rules);
    out[category] = (out[category] ?? 0) + 1;
  }
  return out;
}
