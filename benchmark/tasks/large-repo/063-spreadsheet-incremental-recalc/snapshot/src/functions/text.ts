import { errorValue, isError, toNumber, toText } from '../values.js';
import type { CellValue } from '../values.js';
import { define, flatten, numberArg, scalar } from './registry.js';
import type { Arg, SpreadsheetFunction } from './registry.js';

function textArg(arg: Arg | undefined): string | ReturnType<typeof errorValue> {
  return toText(scalar(arg ?? null));
}

function textFunction(name: string, fn: (text: string) => CellValue): SpreadsheetFunction {
  return define({
    name,
    minArgs: 1,
    maxArgs: 1,
    call: ([arg]) => {
      const text = textArg(arg);
      return isError(text) ? text : fn(text);
    },
  });
}

function slice(name: string, pick: (text: string, count: number) => string): SpreadsheetFunction {
  return define({
    name,
    minArgs: 1,
    maxArgs: 2,
    call: ([arg, countArg]) => {
      const text = textArg(arg);
      const count = countArg === undefined ? 1 : numberArg(countArg);
      if (isError(text)) {
        return text;
      }
      if (isError(count)) {
        return count;
      }
      return count < 0 ? errorValue('#VALUE!') : pick(text, Math.trunc(count));
    },
  });
}

export const TEXT_FUNCTIONS: readonly SpreadsheetFunction[] = [
  define({
    name: 'CONCAT',
    minArgs: 1,
    maxArgs: 255,
    call: (args) => {
      let out = '';
      for (const value of flatten(args)) {
        const text = toText(value);
        if (isError(text)) {
          return text;
        }
        out += text;
      }
      return out;
    },
  }),
  textFunction('LEN', (text) => text.length),
  textFunction('UPPER', (text) => text.toUpperCase()),
  textFunction('LOWER', (text) => text.toLowerCase()),
  textFunction('TRIM', (text) => text.trim().replace(/ +/g, ' ')),
  textFunction('VALUE', (text) => toNumber(text)),
  slice('LEFT', (text, count) => text.slice(0, count)),
  slice('RIGHT', (text, count) => (count === 0 ? '' : text.slice(-count))),
  define({
    name: 'MID',
    minArgs: 3,
    maxArgs: 3,
    call: ([arg, startArg, countArg]) => {
      const text = textArg(arg);
      const start = numberArg(startArg ?? null);
      const count = numberArg(countArg ?? null);
      if (isError(text)) {
        return text;
      }
      if (isError(start)) {
        return start;
      }
      if (isError(count)) {
        return count;
      }
      return start < 1 || count < 0 ? errorValue('#VALUE!') : text.slice(start - 1, start - 1 + count);
    },
  }),
  define({
    name: 'SUBSTITUTE',
    minArgs: 3,
    maxArgs: 3,
    call: ([arg, findArg, replaceArg]) => {
      const text = textArg(arg);
      const find = textArg(findArg);
      const replacement = textArg(replaceArg);
      if (isError(text)) {
        return text;
      }
      if (isError(find)) {
        return find;
      }
      if (isError(replacement)) {
        return replacement;
      }
      return find === '' ? text : text.split(find).join(replacement);
    },
  }),
  define({
    name: 'FIND',
    minArgs: 2,
    maxArgs: 3,
    call: ([findArg, withinArg, startArg]) => {
      const find = textArg(findArg);
      const within = textArg(withinArg);
      const start = startArg === undefined ? 1 : numberArg(startArg);
      if (isError(find)) {
        return find;
      }
      if (isError(within)) {
        return within;
      }
      if (isError(start)) {
        return start;
      }
      const index = within.indexOf(find, start - 1);
      return index === -1 ? errorValue('#VALUE!') : index + 1;
    },
  }),
  define({
    name: 'REPT',
    minArgs: 2,
    maxArgs: 2,
    call: ([arg, timesArg]) => {
      const text = textArg(arg);
      const times = numberArg(timesArg ?? null);
      if (isError(text)) {
        return text;
      }
      if (isError(times)) {
        return times;
      }
      return times < 0 ? errorValue('#VALUE!') : text.repeat(Math.trunc(times));
    },
  }),
];
