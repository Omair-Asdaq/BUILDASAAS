/**
 * A light English stemmer: enough that `batteries` and `battery`, or `chargers` and `charger`, are one term. It
 * only takes plural endings off; anything cleverer belongs to a real stemmer.
 */
export function stem(word: string): string {
  if (word.length < 3) {
    return word;
  }
  if (word.endsWith('ies') && word.length > 4) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.endsWith('sses')) {
    return word.slice(0, -2);
  }
  if (/(?:ch|sh|x|z)es$/.test(word)) {
    return word.slice(0, -2);
  }
  if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us')) {
    return word.slice(0, -1);
  }
  return word;
}
