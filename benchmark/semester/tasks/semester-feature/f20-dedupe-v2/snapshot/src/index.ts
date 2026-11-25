/** An authored feature spec: dedupe (dedupe), hidden acceptance. */

export function dedupeV2(items: readonly string[]): readonly string[] {
  return [...new Set(items)].sort();
}
