/** An authored feature spec: slug (slugify), hidden acceptance. */

export function slugify(text: string): string {
  return text.toLowerCase().replace(/ /g, '-');
}
