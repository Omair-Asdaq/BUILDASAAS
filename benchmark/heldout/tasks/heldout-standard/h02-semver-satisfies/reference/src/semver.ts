// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export interface Version {
  major: number;
  minor: number;
  patch: number;
}

const VERSION = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;

export function parseVersion(text: string): Version | null {
  const match = VERSION.exec(text);
  return match === null
    ? null
    : { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function compare(a: Version, b: Version): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

type Test = (version: Version) => boolean;

function comparator(token: string): Test | null {
  if (token === '*') {
    return () => true;
  }
  const match = /^(>=|<=|>|<|=|\^|~)?(.*)$/.exec(token);
  const operator = match?.[1] ?? '=';
  const target = parseVersion(match?.[2] ?? '');
  if (target === null) {
    return null;
  }
  switch (operator) {
    case '=':
      return (v) => compare(v, target) === 0;
    case '>':
      return (v) => compare(v, target) > 0;
    case '>=':
      return (v) => compare(v, target) >= 0;
    case '<':
      return (v) => compare(v, target) < 0;
    case '<=':
      return (v) => compare(v, target) <= 0;
    case '^': {
      const upper =
        target.major > 0
          ? { major: target.major + 1, minor: 0, patch: 0 }
          : target.minor > 0
            ? { major: 0, minor: target.minor + 1, patch: 0 }
            : { major: 0, minor: 0, patch: target.patch + 1 };
      return (v) => compare(v, target) >= 0 && compare(v, upper) < 0;
    }
    case '~': {
      const upper = { major: target.major, minor: target.minor + 1, patch: 0 };
      return (v) => compare(v, target) >= 0 && compare(v, upper) < 0;
    }
    default:
      return null;
  }
}

export function satisfies(version: string, range: string): boolean {
  const parsed = parseVersion(version);
  if (parsed === null) {
    return false;
  }
  const tokens = range
    .trim()
    .split(/\s+/)
    .filter((token) => token !== '');
  if (tokens.length === 0) {
    return false;
  }
  const tests = tokens.map(comparator);
  if (tests.some((test) => test === null)) {
    return false;
  }
  return tests.every((test) => test !== null && test(parsed));
}
