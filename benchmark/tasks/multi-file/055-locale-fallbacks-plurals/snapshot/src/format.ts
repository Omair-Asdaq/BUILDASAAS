import { I18nError } from './errors.js';
import { formatNumber } from './numbers.js';
import type { Part } from './parse.js';
import { pluralCategory } from './plural.js';

export type Params = Readonly<Record<string, string | number>>;

/** A parsed message with its parameters, as the given locale writes numbers and picks plurals. */
export function render(parts: readonly Part[], locale: string, params: Params, count?: number): string {
  return parts
    .map((part) => {
      switch (part.kind) {
        case 'text':
          return part.text;
        case 'count':
          return count === undefined ? '#' : formatNumber(locale, count);
        case 'arg': {
          const value = params[part.name];
          if (value === undefined) {
            throw new I18nError('missing_param', `the message needs {${part.name}}`);
          }
          return typeof value === 'number' ? formatNumber(locale, value) : value;
        }
        case 'plural': {
          const value = params[part.name];
          if (value === undefined) {
            throw new I18nError('missing_param', `the message needs {${part.name}}`);
          }
          if (typeof value !== 'number') {
            throw new I18nError('invalid_param', `{${part.name}} picks a plural, so it must be a number`);
          }
          const branch =
            part.branches[`=${String(value)}`] ?? part.branches[pluralCategory(locale, value)] ?? part.branches['other'];
          return render(branch ?? [], locale, params, value);
        }
        default: {
          const unknown: never = part;
          throw new Error(`no rendering for ${JSON.stringify(unknown)}`);
        }
      }
    })
    .join('');
}
