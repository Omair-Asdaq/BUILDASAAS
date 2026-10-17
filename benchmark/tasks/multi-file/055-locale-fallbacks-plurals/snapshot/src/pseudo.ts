import { parseMessage, type Part } from './parse.js';

const ACCENTS: Readonly<Record<string, string>> = {
  a: 'á',
  e: 'é',
  i: 'í',
  o: 'ó',
  u: 'ú',
  c: 'ç',
  n: 'ñ',
  y: 'ý',
  A: 'Á',
  E: 'É',
  O: 'Ó',
};

/** Parts written back as message source. */
export function printMessage(parts: readonly Part[]): string {
  return parts
    .map((part) => {
      switch (part.kind) {
        case 'text':
          return part.text;
        case 'count':
          return '#';
        case 'arg':
          return `{${part.name}}`;
        case 'plural':
          return `{${part.name}, plural, ${Object.entries(part.branches)
            .map(([selector, branch]) => `${selector} {${printMessage(branch)}}`)
            .join(' ')}}`;
      }
    })
    .join('');
}

function accented(parts: readonly Part[]): Part[] {
  return parts.map((part): Part => {
    if (part.kind === 'text') {
      return { kind: 'text', text: [...part.text].map((char) => ACCENTS[char] ?? char).join('') };
    }
    if (part.kind === 'plural') {
      return {
        ...part,
        branches: Object.fromEntries(Object.entries(part.branches).map(([selector, branch]) => [selector, accented(branch)])),
      };
    }
    return part;
  });
}

/**
 * `[Chéçkóút ~~~]`: letters accented, padded by 30% of the text's length, in brackets, with every
 * placeholder untouched. Text shown this way was not translated; text cut short will be by a longer language.
 */
export function pseudoLocalize(source: string): string {
  const parts = parseMessage(source);
  const length = parts.reduce((total, part) => total + (part.kind === 'text' ? part.text.length : 0), 0);
  const padding = '~'.repeat(Math.ceil(length * 0.3));
  return `[${printMessage(accented(parts))}${padding === '' ? '' : ` ${padding}`}]`;
}
