import { CalendarError } from '../errors.js';

/** One content line: `NAME;PARAM=VALUE:value`. */
export interface ContentLine {
  readonly name: string;
  readonly params: Readonly<Record<string, string>>;
  readonly value: string;
}

/** Escapes text for a TEXT value: backslashes, semicolons, commas and newlines. */
export function escapeText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

export function unescapeText(text: string): string {
  return text.replace(/\\([\\;,nN])/g, (_, char: string) => (char === 'n' || char === 'N' ? '\n' : char));
}

const ENCODER = new TextEncoder();

/** Folds a line to at most 75 octets, continuing with a space, as RFC 5545 asks. */
export function fold(line: string): string {
  const out: string[] = [];
  let current = '';
  let octets = 0;
  for (const char of line) {
    const size = ENCODER.encode(char).length;
    if (octets + size > (out.length === 0 ? 75 : 74)) {
      out.push(current);
      current = '';
      octets = 0;
    }
    current += char;
    octets += size;
  }
  out.push(current);
  return out.join('\r\n ');
}

/** Joins folded lines back together. */
export function unfold(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
    .filter((line) => line.trim() !== '');
}

export function formatLine(line: ContentLine): string {
  const params = Object.entries(line.params)
    .map(([name, value]) => `;${name}=${/[;:,]/.test(value) ? `"${value}"` : value}`)
    .join('');
  return fold(`${line.name}${params}:${line.value}`);
}

/** Splits `NAME;A=1;B="x:y":value` at the first colon outside quotes. */
export function parseLine(raw: string): ContentLine {
  let quoted = false;
  let colon = -1;
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index];
    if (char === '"') {
      quoted = !quoted;
    } else if (char === ':' && !quoted) {
      colon = index;
      break;
    }
  }
  if (colon <= 0) {
    throw new CalendarError('invalid_ical', `'${raw}' is not a content line`);
  }
  const [name = '', ...paramParts] = raw.slice(0, colon).split(';');
  const params: Record<string, string> = {};
  for (const part of paramParts) {
    const equals = part.indexOf('=');
    if (equals === -1) {
      throw new CalendarError('invalid_ical', `parameter '${part}' has no value`);
    }
    params[part.slice(0, equals).toUpperCase()] = part.slice(equals + 1).replace(/^"(.*)"$/, '$1');
  }
  return { name: name.toUpperCase(), params, value: raw.slice(colon + 1) };
}

/** `PT1H30M`, `P2D`, `P1W` to minutes. */
export function parseDuration(text: string): number {
  const match = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(text);
  if (match === null || text === 'P' || text.endsWith('T')) {
    throw new CalendarError('invalid_ical', `'${text}' is not a duration`);
  }
  const minutes = Number(match[2] ?? 0) * 10_080 + Number(match[3] ?? 0) * 1440 + Number(match[4] ?? 0) * 60 + Number(match[5] ?? 0) + Math.floor(Number(match[6] ?? 0) / 60);
  return match[1] === '-' ? -minutes : minutes;
}

export function formatDuration(minutes: number): string {
  if (minutes % 1440 === 0) {
    return `P${minutes / 1440}D`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `PT${hours > 0 ? `${hours}H` : ''}${rest > 0 || hours === 0 ? `${rest}M` : ''}`;
}
