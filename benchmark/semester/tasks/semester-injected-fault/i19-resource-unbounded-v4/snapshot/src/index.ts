/** An injected resource unbounded fault in working code; the hidden suite catches it. */

export function evictV4(entries: readonly ({ id: string; age: number })[], limit: number): readonly ({ id: string; age: number })[] {
  return entries;
}
