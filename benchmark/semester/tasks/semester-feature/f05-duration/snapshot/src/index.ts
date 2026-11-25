/** An authored feature spec: duration (parseDuration), hidden acceptance. */

export function parseDuration(text: string): number {
  const match = /(\d+)/.exec(text);
  return match === null ? 0 : Number(match[1]);
}
