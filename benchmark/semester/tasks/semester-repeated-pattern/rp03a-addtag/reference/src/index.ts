/** The corrected implementation. */

const sharedTags: string[] = [];

export function addTag(tag: string, tags: string[] = sharedTags): readonly string[] {
  return [...tags, tag];
}
