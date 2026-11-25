/** The corrected implementation. */

export function isEnabledV2(userId: string, percent: number): boolean {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + char.charCodeAt(0)) % 1000;
  return hash % 100 < percent;
}
