export interface Flag {
  key: string;
  percentage: number;
  allow: readonly string[];
  deny: readonly string[];
}

export function bucketOf(key: string, userId: string): number {
  const input = `${key}:${userId}`;
  let hash = 2166136261;

  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  return (hash >>> 0) % 100;
}

export function isEnabled(flag: Flag, userId: string): boolean {
  if (
    !Number.isInteger(flag.percentage) ||
    flag.percentage < 0 ||
    flag.percentage > 100
  ) {
    throw new RangeError("percentage must be an integer from 0 to 100");
  }

  if (flag.deny.includes(userId)) {
    return false;
  }

  if (flag.allow.includes(userId)) {
    return true;
  }

  return bucketOf(flag.key, userId) < flag.percentage;
}
