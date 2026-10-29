import { PkgError } from '../errors.js';

/** A parsed SPDX license expression. */
export type LicenseExpression =
  | { readonly type: 'license'; readonly id: string; readonly orLater: boolean; readonly exception: string | null }
  | { readonly type: 'and' | 'or'; readonly left: LicenseExpression; readonly right: LicenseExpression };

const TOKEN = /\s*(\(|\)|[A-Za-z0-9.+:-]+)/y;

function tokenize(text: string): string[] {
  const tokens: string[] = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < text.length) {
    if (/^\s*$/.test(text.slice(TOKEN.lastIndex))) {
      break;
    }
    const match = TOKEN.exec(text);
    if (match === null) {
      throw new PkgError('invalid_manifest', `'${text}' is not a license expression`);
    }
    tokens.push(match[1] as string);
  }
  return tokens;
}

/** Parses `MIT`, `(MIT OR Apache-2.0) AND BSD-3-Clause`, `GPL-2.0+ WITH Classpath-exception-2.0`; AND binds tighter than OR. */
export function parseLicense(text: string): LicenseExpression {
  const tokens = tokenize(text);
  let position = 0;
  const fail = (message: string): never => {
    throw new PkgError('invalid_manifest', `'${text}' is not a license expression: ${message}`);
  };
  const peek = () => tokens[position];
  const simple = (): LicenseExpression => {
    const token = peek();
    if (token === '(') {
      position += 1;
      const inner = or();
      if (peek() !== ')') {
        fail('a parenthesis is not closed');
      }
      position += 1;
      return inner;
    }
    if (token === undefined || token === ')' || ['AND', 'OR', 'WITH'].includes(token)) {
      fail(token === undefined ? 'it ends early' : `unexpected ${token}`);
    }
    position += 1;
    const id = (token as string).endsWith('+') ? (token as string).slice(0, -1) : (token as string);
    let exception: string | null = null;
    if (peek() === 'WITH') {
      position += 1;
      const next = peek();
      if (next === undefined || ['AND', 'OR', 'WITH', '(', ')'].includes(next)) {
        fail('WITH needs an exception');
      }
      exception = next as string;
      position += 1;
    }
    return { type: 'license', id, orLater: (token as string).endsWith('+'), exception };
  };
  const and = (): LicenseExpression => {
    let left = simple();
    while (peek() === 'AND') {
      position += 1;
      left = { type: 'and', left, right: simple() };
    }
    return left;
  };
  const or = (): LicenseExpression => {
    let left = and();
    while (peek() === 'OR') {
      position += 1;
      left = { type: 'or', left, right: and() };
    }
    return left;
  };
  const expression = or();
  if (position !== tokens.length) {
    fail(`unexpected ${tokens[position]}`);
  }
  return expression;
}

/** The license ids an expression mentions, sorted, each once. */
export function licenseIds(expression: LicenseExpression): string[] {
  const out = new Set<string>();
  const walk = (node: LicenseExpression) => {
    if (node.type === 'license') {
      out.add(node.id);
    } else {
      walk(node.left);
      walk(node.right);
    }
  };
  walk(expression);
  return [...out].sort();
}

/** Whether the expression can be met using only the allowed ids (an OR needs one side, an AND both). */
export function permits(expression: LicenseExpression, allowed: ReadonlySet<string>): boolean {
  if (expression.type === 'license') {
    return allowed.has(expression.id);
  }
  return expression.type === 'and'
    ? permits(expression.left, allowed) && permits(expression.right, allowed)
    : permits(expression.left, allowed) || permits(expression.right, allowed);
}

export function formatLicense(expression: LicenseExpression, parent: 'and' | 'or' | null = null): string {
  if (expression.type === 'license') {
    return `${expression.id}${expression.orLater ? '+' : ''}${expression.exception === null ? '' : ` WITH ${expression.exception}`}`;
  }
  const text = `${formatLicense(expression.left, expression.type)} ${expression.type.toUpperCase()} ${formatLicense(expression.right, expression.type)}`;
  return parent === 'and' && expression.type === 'or' ? `(${text})` : text;
}
