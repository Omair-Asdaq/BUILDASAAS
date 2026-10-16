// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export function uniqueSlug(title: string, taken: ReadonlySet<string>): string {
  let slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (slug === '') {
    slug = 'item';
  }
  slug = slug.slice(0, 40).replace(/-+$/g, '');
  if (!taken.has(slug)) {
    return slug;
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${slug}-${String(n)}`;
    if (!taken.has(candidate)) {
      return candidate;
    }
  }
}
