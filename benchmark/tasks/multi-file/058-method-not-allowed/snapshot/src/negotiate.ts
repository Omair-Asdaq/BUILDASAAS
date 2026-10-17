import { header } from './headers.js';
import type { Request } from './http.js';

interface Range {
  readonly range: string;
  readonly q: number;
}

function parseAccept(accept: string): Range[] {
  return accept.split(',').map((part) => {
    const [range, ...params] = part.split(';').map((item) => item.trim());
    const q = params.find((param) => param.startsWith('q='));
    return { range: range.toLowerCase(), q: q === undefined ? 1 : Number(q.slice(2)) };
  });
}

/** How much the ranges want a type: the q of its most specific range (`text/csv`, then `text/*`, then `* /*`). */
function qualityOf(type: string, ranges: readonly Range[]): number {
  const [main] = type.split('/');
  const exact = ranges.find((range) => range.range === type);
  const partial = ranges.find((range) => range.range === `${main}/*`);
  const any = ranges.find((range) => range.range === '*/*');
  return (exact ?? partial ?? any)?.q ?? 0;
}

/** The offered type the request's `accept` wants most, the earlier offered on a tie; null when it wants none. */
export function negotiate(request: Request, offered: readonly string[]): string | null {
  const ranges = parseAccept(header(request, 'accept') ?? '*/*');
  let best: string | null = null;
  let bestQuality = 0;
  for (const type of offered) {
    const quality = qualityOf(type, ranges);
    if (quality > bestQuality) {
      best = type;
      bestQuality = quality;
    }
  }
  return best;
}
