import { isPrivateHost } from '@buildasaas/model-gateway';

/**
 * Search-result URLs are untrusted input: they come from a result page or a search API and are then
 * fetched by the source pipeline. These helpers normalise one into the form that is deduplicated,
 * filtered and recorded, or refuse it. The refusal is what keeps a result pointing at a private
 * address, a non-https scheme or a metadata service out of the run before anything fetches it.
 */

/** Tracking parameters that never change which page is meant, so they are dropped before dedupe. */
const TRACKING_PARAMS = [
  /^utm_/,
  /^gclid$/,
  /^dclid$/,
  /^fbclid$/,
  /^msclkid$/,
  /^igshid$/,
  /^mc_cid$/,
  /^mc_eid$/,
  /^ref_src$/,
  /^ref_url$/,
];

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

/** Decode the HTML entities a result page writes into its links and snippets. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    const key = name.toLowerCase();
    if (key.startsWith('#x')) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[key] ?? whole;
  });
}

/**
 * The page a DuckDuckGo result link really points at. DuckDuckGo wraps every result in
 * `//duckduckgo.com/l/?uddg=<encoded target>&rut=…`, so the wrapper is unwrapped before anything
 * else looks at the URL. Anything else is returned as it was.
 */
export function unwrapDuckDuckGoUrl(href: string): string {
  const trimmed = href.trim();
  if (trimmed === '') {
    return trimmed;
  }
  let probe = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const url = new URL(probe);
    if (!/(^|\.)duckduckgo\.com$/i.test(url.hostname)) {
      return trimmed;
    }
    const target = url.searchParams.get('uddg');
    if (target !== null && target.trim() !== '') {
      return decodeEntities(target.trim());
    }
    return trimmed;
  } catch {
    // A relative or malformed link is not a redirect wrapper; hand it back untouched.
    probe = '';
    return trimmed;
  }
}

/**
 * The canonical form of a candidate URL, or `null` when it may not be fetched at all.
 *
 * https only (the source pipeline refuses anything else), no credentials, no fragment, tracking
 * parameters removed, lowercased host, and no trailing slash on the path — so the same page found by
 * two queries is one candidate. A private, link-local or metadata address is refused here, before the
 * fetch guard sees it, so a search result can never point the run at an internal service.
 */
export function canonicalizeUrl(raw: string): string | null {
  const unwrapped = unwrapDuckDuckGoUrl(raw);
  let url: URL;
  try {
    url = new URL(unwrapped);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') {
    return null;
  }
  if (url.username !== '' || url.password !== '') {
    return null;
  }
  if (isPrivateHost(url.hostname)) {
    return null;
  }
  url.hash = '';
  const kept = [...url.searchParams.entries()].filter(
    ([name]) => !TRACKING_PARAMS.some((pattern) => pattern.test(name.toLowerCase())),
  );
  url.search = '';
  for (const [name, value] of kept) {
    url.searchParams.append(name, value);
  }
  url.hostname = url.hostname.toLowerCase();
  if (url.pathname.length > 1 && url.pathname.endsWith('/')) {
    url.pathname = url.pathname.replace(/\/+$/, '');
  }
  return url.toString();
}

/** The host of a URL, or `null` when it is not one. */
export function hostOf(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** True when `host` is `domain` or a subdomain of it. */
export function domainMatches(host: string, domain: string): boolean {
  const target = domain.trim().toLowerCase().replace(/^\.+/, '');
  if (target === '') {
    return false;
  }
  const name = host.toLowerCase();
  return name === target || name.endsWith(`.${target}`);
}

/** True when a host is inside any of the given domains. */
export function hostIn(host: string, domains: readonly string[]): boolean {
  return domains.some((domain) => domainMatches(host, domain));
}
