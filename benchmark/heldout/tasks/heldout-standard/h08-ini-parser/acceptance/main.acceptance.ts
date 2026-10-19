// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { IniError, parseIni } from '../snapshot/src/ini.js';

function errorLine(text: string): number {
  try {
    parseIni(text);
  } catch (error) {
    if (error instanceof IniError) {
      return error.line;
    }
    throw error;
  }
  throw new Error('expected an IniError');
}

describe('parseIni', () => {
  it('reads sections and keys, with keys before any header in ""', () => {
    expect(parseIni('name = demo\n[server]\nhost = localhost\nport=8080\n')).toEqual({
      '': { name: 'demo' },
      server: { host: 'localhost', port: '8080' },
    });
  });

  it('ignores comments, blank lines and surrounding whitespace, on \\n or \\r\\n', () => {
    expect(parseIni('; a comment\r\n# another\r\n\r\n  [a]  \r\n  k = v  \r\n')).toEqual({ a: { k: 'v' } });
  });

  it('keeps an empty section, continues a repeated one, and keeps the last of a repeated key', () => {
    expect(parseIni('[empty]')).toEqual({ empty: {} });
    expect(parseIni('[a]\nk=1\n[b]\nj=2\n[ a ]\nk=3')).toEqual({ a: { k: '3' }, b: { j: '2' } });
  });

  it('splits at the first = and keeps the rest of the value as written', () => {
    expect(parseIni('eq = a=b\nurl = http://x;y #z')).toEqual({ '': { eq: 'a=b', url: 'http://x;y #z' } });
    expect(parseIni('blank =')).toEqual({ '': { blank: '' } });
  });

  it('unquotes a quoted value', () => {
    expect(parseIni('k = "a \\"b\\" ; c"')).toEqual({ '': { k: 'a "b" ; c' } });
    expect(parseIni('p = "C:\\\\dir"')).toEqual({ '': { p: 'C:\\dir' } });
    expect(parseIni('s = "  padded  "   ')).toEqual({ '': { s: '  padded  ' } });
  });

  it('names the line it cannot read', () => {
    expect(errorLine('just text')).toBe(1);
    expect(errorLine('[a]\n= v')).toBe(2);
    expect(errorLine('[a]\n\nk = "unterminated')).toBe(3);
    expect(errorLine('k = "x" y')).toBe(1);
    expect(errorLine('[]')).toBe(1);
    expect(errorLine('[a')).toBe(1);
  });
});
