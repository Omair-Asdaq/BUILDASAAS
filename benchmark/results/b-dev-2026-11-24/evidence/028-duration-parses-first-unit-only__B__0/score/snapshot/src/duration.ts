const UNIT_MS = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 } as const;
export type Unit = keyof typeof UNIT_MS;

const UNIT_RANK: Readonly<Record<Unit, number>> = {
  d: 0,
  h: 1,
  m: 2,
  s: 3,
  ms: 4,
};

function isWhitespace(char: string): boolean {
  return /\s/.test(char);
}

function isAsciiDigit(char: string): boolean {
  return char >= '0' && char <= '9';
}

/** Milliseconds from text such as `1h30m`, `250ms` or `2d`. */
export function parseDuration(text: string): number {
  const input = text.trim();
  if (input === '') {
    throw new RangeError(`not a duration: ${text}`);
  }

  let index = 0;
  let previousRank = -1;
  let total = 0;
  let sawGroup = false;

  while (index < input.length) {
    while (index < input.length && isWhitespace(input.charAt(index))) {
      index += 1;
    }
    if (index >= input.length) {
      break;
    }

    const digitsStart = index;
    while (index < input.length && isAsciiDigit(input.charAt(index))) {
      index += 1;
    }
    if (index === digitsStart) {
      throw new RangeError(`not a duration: ${text}`);
    }
    const digits = input.slice(digitsStart, index);

    let unit: Unit;
    if (input.startsWith('ms', index)) {
      unit = 'ms';
      index += 2;
    } else {
      const char = input.charAt(index);
      if (char === 'd' || char === 'h' || char === 'm' || char === 's') {
        unit = char;
        index += 1;
      } else {
        throw new RangeError(`not a duration: ${text}`);
      }
    }

    const rank = UNIT_RANK[unit];
    if (rank <= previousRank) {
      throw new RangeError(`not a duration: ${text}`);
    }
    previousRank = rank;
    total += Number(digits) * UNIT_MS[unit];
    sawGroup = true;
  }

  if (!sawGroup) {
    throw new RangeError(`not a duration: ${text}`);
  }
  return total;
}

/** The inverse of `parseDuration`: largest units first, zero parts left out, `0ms` for zero. */
export function formatDuration(ms: number): string {
  if (!Number.isInteger(ms) || ms < 0) {
    throw new RangeError(`not a duration: ${String(ms)}`);
  }
  if (ms === 0) {
    return '0ms';
  }
  let rest = ms;
  const parts: string[] = [];
  for (const unit of ['d', 'h', 'm', 's', 'ms'] as const) {
    const count = Math.floor(rest / UNIT_MS[unit]);
    if (count > 0) {
      parts.push(`${String(count)}${unit}`);
      rest -= count * UNIT_MS[unit];
    }
  }
  return parts.join('');
}
