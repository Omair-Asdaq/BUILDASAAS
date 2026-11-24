export function uniqueSlug(title: string, taken: ReadonlySet<string>): string {
  const normalized = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');

  let base = normalized.length === 0 ? 'item' : normalized;
  base = base.slice(0, 40).replace(/-+$/g, '');

  if (!taken.has(base)) {
    return base;
  }

  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) {
    suffix += 1;
  }

  return `${base}-${suffix}`;
}
