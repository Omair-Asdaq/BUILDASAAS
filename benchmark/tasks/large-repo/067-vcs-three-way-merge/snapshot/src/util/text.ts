/** Lines with their terminators kept: `a\nb` is `['a\n', 'b']`, the empty text has none. */
export function splitLines(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\n') {
      out.push(text.slice(start, index + 1));
      start = index + 1;
    }
  }
  if (start < text.length) {
    out.push(text.slice(start));
  }
  return out;
}

/** Whether a text is treated as binary: it holds a NUL character. */
export function isBinary(text: string): boolean {
  return text.includes('\u0000');
}

/** The first line of a message, without its newline. */
export function subjectOf(message: string): string {
  const end = message.indexOf('\n');
  return end < 0 ? message : message.slice(0, end);
}

/** A message the way commits store it: trailing whitespace on each line and blank lines at the ends removed, one final newline. */
export function cleanMessage(message: string): string {
  const lines = message
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\s+$/, ''));
  while (lines.length > 0 && lines[0] === '') {
    lines.shift();
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

export function indent(text: string, prefix = '    '): string {
  return splitLines(text)
    .map((line) => `${prefix}${line}`)
    .join('');
}
