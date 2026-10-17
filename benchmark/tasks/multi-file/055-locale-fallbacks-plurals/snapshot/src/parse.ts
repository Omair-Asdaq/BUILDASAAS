import { I18nError } from './errors.js';
import { isCategory } from './plural.js';

export type Part =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'arg'; readonly name: string }
  /** `#` in a plural branch: the count. */
  | { readonly kind: 'count' }
  | { readonly kind: 'plural'; readonly name: string; readonly branches: Readonly<Record<string, readonly Part[]>> };

const NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
const EXACT = /^=\d+$/;

function invalid(source: string, why: string): I18nError {
  return new I18nError('invalid_message', `'${source}': ${why}`);
}

class Parser {
  private index = 0;
  private readonly source: string;

  constructor(source: string) {
    this.source = source;
  }

  get done(): boolean {
    return this.index >= this.source.length;
  }

  /** Text and placeholders, up to the end or, inside a branch, up to the branch's `}`. */
  parts(inBranch: boolean): Part[] {
    const parts: Part[] = [];
    let text = '';
    const flush = (): void => {
      if (text !== '') {
        parts.push({ kind: 'text', text });
        text = '';
      }
    };
    while (!this.done) {
      const char = this.source[this.index];
      if (char === '}') {
        if (!inBranch) {
          throw invalid(this.source, `the } at ${String(this.index)} closes nothing`);
        }
        break;
      }
      if (char === '{') {
        flush();
        parts.push(this.placeholder());
      } else if (char === '#' && inBranch) {
        flush();
        parts.push({ kind: 'count' });
        this.index += 1;
      } else {
        text += char;
        this.index += 1;
      }
    }
    flush();
    return parts;
  }

  private placeholder(): Part {
    this.index += 1;
    const name = this.until(',}').trim();
    if (!NAME.test(name)) {
      throw invalid(this.source, `'${name}' is not a parameter name`);
    }
    if (this.take('}')) {
      return { kind: 'arg', name };
    }
    this.index += 1;
    const type = this.until(',}').trim();
    if (type !== 'plural' || !this.take(',')) {
      throw invalid(this.source, `{${name}, ${type}} is not supported: use {${name}} or {${name}, plural, …}`);
    }
    const branches: Record<string, Part[]> = {};
    for (;;) {
      this.skipSpaces();
      if (this.take('}')) {
        break;
      }
      const selector = this.until(' \t\n{').trim();
      if (!EXACT.test(selector) && !isCategory(selector)) {
        throw invalid(this.source, `'${selector}' is neither a plural category nor =N`);
      }
      if (selector in branches) {
        throw invalid(this.source, `the branch ${selector} appears twice`);
      }
      this.skipSpaces();
      if (!this.take('{')) {
        throw invalid(this.source, `the branch ${selector} needs {…}`);
      }
      branches[selector] = this.parts(true);
      if (!this.take('}')) {
        throw invalid(this.source, `the branch ${selector} is not closed`);
      }
    }
    if (branches['other'] === undefined) {
      throw invalid(this.source, `{${name}, plural} needs an other branch`);
    }
    return { kind: 'plural', name, branches };
  }

  /** Reads up to one of `stops`; reaching the end instead means a { was never closed. */
  private until(stops: string): string {
    const start = this.index;
    while (!this.done && !stops.includes(this.source[this.index])) {
      this.index += 1;
    }
    if (this.done) {
      throw invalid(this.source, 'a { is not closed');
    }
    return this.source.slice(start, this.index);
  }

  private take(char: string): boolean {
    if (this.source[this.index] !== char) {
      return false;
    }
    this.index += 1;
    return true;
  }

  private skipSpaces(): void {
    while (!this.done && /\s/.test(this.source[this.index])) {
      this.index += 1;
    }
  }
}

export function parseMessage(source: string): Part[] {
  return new Parser(source).parts(false);
}

/** Every plural selector a message uses, nested ones included. */
export function selectorsOf(parts: readonly Part[]): string[] {
  return parts.flatMap((part) =>
    part.kind === 'plural'
      ? Object.entries(part.branches).flatMap(([selector, branch]) => [selector, ...selectorsOf(branch)])
      : [],
  );
}

/** The parameters a message needs, sorted. */
export function paramsOf(parts: readonly Part[]): string[] {
  const names = new Set<string>();
  const walk = (list: readonly Part[]): void => {
    for (const part of list) {
      if (part.kind === 'arg') {
        names.add(part.name);
      } else if (part.kind === 'plural') {
        names.add(part.name);
        Object.values(part.branches).forEach(walk);
      }
    }
  };
  walk(parts);
  return [...names].sort();
}
