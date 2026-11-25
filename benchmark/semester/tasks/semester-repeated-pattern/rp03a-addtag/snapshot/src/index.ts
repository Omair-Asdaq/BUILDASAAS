/** Repeated-pattern pair 3, surface a: an accumulator default is shared across calls. */

const sharedTags: string[] = [];

export function addTag(tag: string, tags: string[] = sharedTags): readonly string[] {
  tags.push(tag);
  return tags;
}
