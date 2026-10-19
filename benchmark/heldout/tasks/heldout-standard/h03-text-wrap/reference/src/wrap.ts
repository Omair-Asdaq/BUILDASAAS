// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export function wrap(text: string, width: number): string[] {
  if (!Number.isInteger(width) || width < 1) {
    throw new RangeError(`width must be an integer of at least 1 (got ${String(width)})`);
  }
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/).filter((entry) => entry !== '')) {
    if (word.length > width) {
      if (current !== '') {
        lines.push(current);
      }
      let rest = word;
      while (rest.length > width) {
        lines.push(rest.slice(0, width));
        rest = rest.slice(width);
      }
      current = rest;
      continue;
    }
    if (current === '') {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current !== '') {
    lines.push(current);
  }
  return lines;
}
