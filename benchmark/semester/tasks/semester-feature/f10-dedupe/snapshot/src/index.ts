/** An authored feature spec: dedupe (dedupe), hidden acceptance. */

export function dedupe(items: readonly string[]): readonly string[] {
  return [...new Set(items)].sort();
}
