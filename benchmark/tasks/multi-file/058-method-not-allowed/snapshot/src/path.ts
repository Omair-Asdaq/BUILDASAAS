import { HttpError, RouterError } from './errors.js';

export interface Pattern {
  readonly source: string;
  readonly regex: RegExp;
  /** The params, in order. */
  readonly names: readonly string[];
}

const PARAM = /^:([a-zA-Z_][a-zA-Z0-9_]*)(?:\((.+)\))?$/;
const REST = /^\*([a-zA-Z_][a-zA-Z0-9_]*)$/;
const STATIC = /^[a-zA-Z0-9._~-]+$/;

function segmentsOf(source: string): string[] {
  return source === '/' ? [] : source.slice(1).split('/');
}

function decodeParam(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    throw new HttpError(400, `'${text}' is not valid percent-encoding`);
  }
}

/**
 * `/users/:id(\d+)/files/*path`: static segments, `:name` params with an optional regular expression for the
 * segment, and a last `*name` for the rest of the path. A trailing slash in a path is ignored.
 */
export function compilePattern(source: string): Pattern {
  if (!source.startsWith('/')) {
    throw new RouterError('invalid_route', `'${source}' does not start with /`);
  }
  const segments = segmentsOf(source);
  const names: string[] = [];
  const parts = segments.map((segment, index) => {
    const param = PARAM.exec(segment);
    if (param !== null) {
      names.push(param[1]);
      return `/(?<${param[1]}>${param[2] ?? '[^/]+'})`;
    }
    const rest = REST.exec(segment);
    if (rest !== null) {
      if (index !== segments.length - 1) {
        throw new RouterError('invalid_route', `*${rest[1]} must be the last segment of ${source}`);
      }
      names.push(rest[1]);
      return `/(?<${rest[1]}>.*)`;
    }
    if (!STATIC.test(segment)) {
      throw new RouterError('invalid_route', `'${segment}' in ${source} is not a path segment`);
    }
    return `/${segment.replace(/\./g, '\\.')}`;
  });
  if (new Set(names).size !== names.length) {
    throw new RouterError('invalid_route', `${source} names a param twice`);
  }
  try {
    return { source, regex: new RegExp(`^${parts.join('')}/?$`), names };
  } catch {
    throw new RouterError('invalid_route', `${source} has a param pattern that is not a regular expression`);
  }
}

/** The params when the path matches, decoded; null when it does not. */
export function matchPattern(pattern: Pattern, path: string): Record<string, string> | null {
  const match = pattern.regex.exec(path);
  if (match === null) {
    return null;
  }
  return Object.fromEntries(pattern.names.map((name) => [name, decodeParam(match.groups?.[name] ?? '')]));
}

/** The path of a pattern with these params, encoded: `/users/42`. */
export function buildPath(pattern: Pattern, params: Readonly<Record<string, string | number>>): string {
  const segments = segmentsOf(pattern.source).map((segment) => {
    const param = PARAM.exec(segment) ?? REST.exec(segment);
    if (param === null) {
      return segment;
    }
    const value = params[param[1]];
    if (value === undefined) {
      throw new RouterError('invalid_params', `${pattern.source} needs ${param[1]}`);
    }
    return segment.startsWith('*')
      ? String(value).split('/').map(encodeURIComponent).join('/')
      : encodeURIComponent(String(value));
  });
  const path = `/${segments.join('/')}`;
  if (matchPattern(pattern, path) === null) {
    throw new RouterError('invalid_params', `${path} does not match ${pattern.source}`);
  }
  return path;
}
