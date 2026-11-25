/** The corrected implementation. */

export function evict(entries: readonly ({ id: string; age: number })[], limit: number): readonly ({ id: string; age: number })[] {
  return [...entries].sort((a, b) => a.age - b.age).slice(0, Math.max(0, limit));
}
