// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
/** Split `totalMinor` (an amount in cents) in proportion to `weights`, by the largest remainder. */
export function allocate(totalMinor: number, weights: readonly number[]): number[] {
  if (!Number.isInteger(totalMinor) || totalMinor < 0) {
    throw new RangeError('totalMinor must be a non-negative integer');
  }
  if (weights.length === 0 || weights.some((weight) => !Number.isInteger(weight) || weight < 0)) {
    throw new RangeError('weights must be a non-empty list of non-negative integers');
  }
  const sum = weights.reduce((total, weight) => total + weight, 0);
  if (sum === 0) {
    throw new RangeError('weights must not all be zero');
  }
  const shares = weights.map((weight) => Math.floor((totalMinor * weight) / sum));
  const remainders = weights.map((weight) => (totalMinor * weight) % sum);
  let left = totalMinor - shares.reduce((total, share) => total + share, 0);
  const order = weights
    .map((_, index) => index)
    .sort((a, b) => remainders[b] - remainders[a] || a - b);
  for (const index of order) {
    if (left === 0) {
      break;
    }
    shares[index] += 1;
    left -= 1;
  }
  return shares;
}
