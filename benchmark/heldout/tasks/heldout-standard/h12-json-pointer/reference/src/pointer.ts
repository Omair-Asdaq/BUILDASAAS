// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
function tokens(pointer: string): string[] {
  if (pointer === '') {
    return [];
  }
  if (!pointer.startsWith('/')) {
    throw new SyntaxError(`a JSON pointer starts with "/": "${pointer}"`);
  }
  return pointer
    .slice(1)
    .split('/')
    .map((token) => token.replace(/~1/g, '/').replace(/~0/g, '~'));
}

const INDEX = /^(0|[1-9][0-9]*)$/;

function isContainer(value: unknown): value is Record<string, unknown> | unknown[] {
  return typeof value === 'object' && value !== null;
}

function step(current: unknown, token: string): unknown {
  if (Array.isArray(current)) {
    return INDEX.test(token) ? current[Number(token)] : undefined;
  }
  if (isContainer(current)) {
    return Object.prototype.hasOwnProperty.call(current, token)
      ? (current as Record<string, unknown>)[token]
      : undefined;
  }
  return undefined;
}

export function getAt(doc: unknown, pointer: string): unknown {
  let current: unknown = doc;
  for (const token of tokens(pointer)) {
    current = step(current, token);
    if (current === undefined) {
      return undefined;
    }
  }
  return current;
}

function setIn(current: unknown, path: readonly string[], value: unknown): unknown {
  const [token, ...rest] = path;
  if (token === undefined) {
    return value;
  }
  if (Array.isArray(current)) {
    const index = token === '-' ? current.length : INDEX.test(token) ? Number(token) : -1;
    if (index < 0 || index > current.length || (rest.length > 0 && index >= current.length)) {
      throw new RangeError(`no array position "${token}"`);
    }
    const copy = [...current];
    copy[index] = setIn(current[index], rest, value);
    return copy;
  }
  if (isContainer(current)) {
    const record = current as Record<string, unknown>;
    const own = Object.prototype.hasOwnProperty.call(record, token);
    if (rest.length > 0 && !own) {
      throw new RangeError(`no parent "${token}"`);
    }
    return { ...record, [token]: setIn(own ? record[token] : undefined, rest, value) };
  }
  throw new RangeError(`cannot step into a value that is not an object or an array at "${token}"`);
}

export function setAt(doc: unknown, pointer: string, value: unknown): unknown {
  return setIn(doc, tokens(pointer), value);
}
