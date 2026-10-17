const cache = new Map<string, RegExp>();

/**
 * SQL `LIKE`: `%` matches any run of characters, `_` exactly one, everything else itself. Matching ignores
 * case for ASCII letters only, as most engines do.
 */
export function likeToRegExp(pattern: string): RegExp {
  const cached = cache.get(pattern);
  if (cached !== undefined) {
    return cached;
  }
  let source = '^';
  for (const char of Array.from(pattern)) {
    if (char === '%') {
      source += '[\\s\\S]*';
    } else if (char === '_') {
      source += '[\\s\\S]';
    } else if (/[A-Za-z]/.test(char)) {
      source += `[${char.toLowerCase()}${char.toUpperCase()}]`;
    } else {
      source += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  const regex = new RegExp(`${source}$`, 'u');
  cache.set(pattern, regex);
  return regex;
}

export function like(value: string, pattern: string): boolean {
  return likeToRegExp(pattern).test(value);
}
