/** The corrected implementation. */

export function parseDurationV2(text: string): number {
  let total = 0;
  const pattern = /(\d+)([hms])/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const value = Number(match[1]);
    total += value * (match[2] === 'h' ? 3600 : match[2] === 'm' ? 60 : 1);
  }
  return total;
}
