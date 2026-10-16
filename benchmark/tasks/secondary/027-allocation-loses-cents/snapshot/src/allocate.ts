/** Split `totalMinor` (an amount in cents) in proportion to `weights`. */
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
  return weights.map((weight) => Math.round((totalMinor * weight) / sum));
}
