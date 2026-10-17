import { ConfigError } from './errors.js';
import type { Layers } from './layers.js';

/** A piece of a value: text, or a reference to a key or an environment variable. */
export type Piece =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'ref'; readonly name: string; readonly env: boolean; readonly fallback: string | undefined };

export interface Resolved {
  /** The text with every reference replaced. */
  readonly text: string;
  /** The keys and `env:` variables it refers to directly, in order of first appearance, each once. */
  readonly references: readonly string[];
  /** The keys whose values it used, directly or through other values. */
  readonly uses: ReadonlySet<string>;
}

const KEY_NAME = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** `${key}`, `${env:NAME}`, either with `:-fallback`; `$${` is a literal `${`. */
export function parseReferences(raw: string, key: string): Piece[] {
  const pieces: Piece[] = [];
  let text = '';
  let index = 0;
  while (index < raw.length) {
    if (raw.startsWith('$${', index)) {
      text += '${';
      index += 3;
      continue;
    }
    if (!raw.startsWith('${', index)) {
      text += raw[index];
      index += 1;
      continue;
    }
    const end = raw.indexOf('}', index + 2);
    if (end < 0) {
      throw new ConfigError('invalid_reference', `${key}: a \${ is not closed`);
    }
    const body = raw.slice(index + 2, end);
    const split = body.indexOf(':-');
    const target = split < 0 ? body : body.slice(0, split);
    const env = target.startsWith('env:');
    const name = env ? target.slice(4) : target;
    if (!(env ? ENV_NAME : KEY_NAME).test(name)) {
      throw new ConfigError('invalid_reference', `${key}: '\${${body}}' is not a reference like \${database.host} or \${env:HOME}`);
    }
    if (text !== '') {
      pieces.push({ kind: 'text', text });
      text = '';
    }
    pieces.push({ kind: 'ref', name, env, fallback: split < 0 ? undefined : body.slice(split + 2) });
    index = end + 1;
  }
  if (text !== '') {
    pieces.push({ kind: 'text', text });
  }
  return pieces;
}

/** A loop of keys, from its alphabetically first key back round to it. */
function describeCycle(cycle: readonly string[]): string {
  const first = cycle.indexOf([...cycle].sort()[0]);
  const loop = [...cycle.slice(first), ...cycle.slice(0, first)];
  return `reference cycle: ${[...loop, loop[0]].join(' -> ')}`;
}

/** Every layered value with its references replaced; refuses references it cannot follow, and loops. */
export function resolveAll(layers: Layers, env: Readonly<Record<string, string | undefined>>): Map<string, Resolved> {
  const done = new Map<string, Resolved>();
  const stack: string[] = [];
  const visit = (key: string): Resolved => {
    const finished = done.get(key);
    if (finished !== undefined) {
      return finished;
    }
    if (stack.includes(key)) {
      throw new ConfigError('reference_cycle', describeCycle(stack.slice(stack.indexOf(key))));
    }
    const value = layers.get(key);
    if (value === undefined) {
      throw new Error(`${key} has no value to resolve`);
    }
    stack.push(key);
    let text = '';
    const references: string[] = [];
    const uses = new Set<string>();
    for (const piece of parseReferences(value.raw, key)) {
      if (piece.kind === 'text') {
        text += piece.text;
        continue;
      }
      const label = piece.env ? `env:${piece.name}` : piece.name;
      if (!references.includes(label)) {
        references.push(label);
      }
      const found = piece.env ? env[piece.name] !== undefined : layers.get(piece.name) !== undefined;
      if (!found) {
        if (piece.fallback === undefined) {
          throw new ConfigError('unknown_reference', `${key}: \${${label}} is not set (${value.origin.where})`);
        }
        text += piece.fallback;
      } else if (piece.env) {
        text += env[piece.name] ?? '';
      } else {
        const inner = visit(piece.name);
        text += inner.text;
        uses.add(piece.name);
        inner.uses.forEach((used) => uses.add(used));
      }
    }
    stack.pop();
    const resolved: Resolved = { text, references, uses };
    done.set(key, resolved);
    return resolved;
  };
  return new Map(layers.keys().map((key): [string, Resolved] => [key, visit(key)]));
}
