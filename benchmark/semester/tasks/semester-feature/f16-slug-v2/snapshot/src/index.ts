/** An authored feature spec: slug (slugify), hidden acceptance. */

export function slugifyV2(text: string): string {
  return text.toLowerCase().replace(/ /g, '-');
}
