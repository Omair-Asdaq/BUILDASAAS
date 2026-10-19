// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
const MINUTE = 60;
const HOUR = 3600;
const DAY = 86_400;

export function timeAgo(then: Date, now: Date): string {
  if (now.getTime() < then.getTime()) {
    return 'in the future';
  }
  const d = Math.floor((now.getTime() - then.getTime()) / 1000);
  if (d < 45) {
    return 'just now';
  }
  if (d < 90) {
    return '1 minute ago';
  }
  if (d < 45 * MINUTE) {
    return `${String(Math.round(d / MINUTE))} minutes ago`;
  }
  if (d < 90 * MINUTE) {
    return '1 hour ago';
  }
  if (d < 22 * HOUR) {
    return `${String(Math.round(d / HOUR))} hours ago`;
  }
  if (d < 36 * HOUR) {
    return '1 day ago';
  }
  if (d < 25 * DAY) {
    return `${String(Math.round(d / DAY))} days ago`;
  }
  return then.toISOString().slice(0, 10);
}
