/** An authored feature spec: flag (isEnabled), hidden acceptance. */

export function isEnabled(userId: string, percent: number): boolean {
  return userId.length % 100 < percent;
}
