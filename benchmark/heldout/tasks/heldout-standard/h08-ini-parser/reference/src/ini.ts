// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export class IniError extends Error {
  constructor(
    message: string,
    readonly line: number,
  ) {
    super(`line ${String(line)}: ${message}`);
    this.name = 'IniError';
  }
}

function unquote(raw: string, line: number): string {
  let out = '';
  let index = 1;
  while (index < raw.length) {
    const ch = raw[index];
    if (ch === '\\' && (raw[index + 1] === '"' || raw[index + 1] === '\\')) {
      out += raw[index + 1];
      index += 2;
      continue;
    }
    if (ch === '"') {
      if (raw.slice(index + 1).trim() !== '') {
        throw new IniError('text after the closing quote', line);
      }
      return out;
    }
    out += ch;
    index += 1;
  }
  throw new IniError('a quoted value is not closed', line);
}

export function parseIni(text: string): Record<string, Record<string, string>> {
  const result: Record<string, Record<string, string>> = {};
  let section: string | null = null;
  const lines = text.split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = raw.trim();
    const number = index + 1;
    if (line === '' || line.startsWith(';') || line.startsWith('#')) {
      return;
    }
    const header = /^\[([^\]]*)\]$/.exec(line);
    if (header !== null) {
      const name = (header[1] ?? '').trim();
      if (name === '') {
        throw new IniError('a section needs a name', number);
      }
      section = name;
      result[name] ??= {};
      return;
    }
    const equals = line.indexOf('=');
    if (equals === -1) {
      throw new IniError('not a key = value line', number);
    }
    const key = line.slice(0, equals).trim();
    if (key === '') {
      throw new IniError('a key must not be empty', number);
    }
    const rawValue = line.slice(equals + 1).trim();
    const value = rawValue.startsWith('"') ? unquote(rawValue, number) : rawValue;
    const bucket = (result[section ?? ''] ??= {});
    bucket[key] = value;
  });
  return result;
}
