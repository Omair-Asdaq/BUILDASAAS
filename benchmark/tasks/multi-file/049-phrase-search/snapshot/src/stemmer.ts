/** `l`, `s` and `z` stay doubled when an ending comes off: `falling` is `fall`, `missed` is `miss`. */
function undouble(stem: string): string {
  const last = stem.at(-1);
  if (last !== undefined && stem.at(-2) === last && !'lsz'.includes(last) && !/[aeiou]/.test(last)) {
    return stem.slice(0, -1);
  }
  return stem;
}

/**
 * A deliberately small stemmer, so that `passwords` finds `password` and `resetting` finds `reset`. Words of
 * three letters or fewer, and words with a digit, are left alone.
 */
export function stem(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) {
    return word;
  }
  if (word.endsWith('ies') && word.length > 4) {
    return `${word.slice(0, -3)}y`;
  }
  if (word.endsWith('sses')) {
    return word.slice(0, -2);
  }
  if (word.endsWith('ss') || word.endsWith('us') || word.endsWith('is')) {
    return word;
  }
  for (const suffix of ['ing', 'ed']) {
    if (word.endsWith(suffix) && word.length - suffix.length >= 3) {
      return undouble(word.slice(0, -suffix.length));
    }
  }
  if (word.endsWith('s')) {
    return word.slice(0, -1);
  }
  return word;
}
