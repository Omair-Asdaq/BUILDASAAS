import { SearchError } from './errors.js';
import { termOf } from './tokenize.js';

/** What a search for each term also finds: its synonyms, as terms (README, "Synonyms"). */
export type Expansions = ReadonlyMap<string, ReadonlySet<string>>;

function termsOf(side: string, rule: string): string[] {
  return side.split(',').map((entry) => {
    const term = termOf(entry.trim());
    if (term === null) {
      throw new SearchError('invalid_input', `"${rule}": each side names single words, not "${entry.trim()}"`);
    }
    return term;
  });
}

/**
 * The search team's rules (README, "Synonyms"): `a, b, c` is a set, each word finding the others; `a => b, c` is one
 * way, `a` finding `b` and `c` and not the reverse. Words are matched as documents' words are: lower-cased,
 * unaccented and stemmed. A rule that cannot be read refuses the whole set.
 */
export function parseSynonyms(rules: readonly string[]): Expansions {
  const expansions = new Map<string, Set<string>>();
  const add = (from: string, to: string): void => {
    if (from !== to) {
      const found = expansions.get(from) ?? new Set<string>();
      found.add(to);
      expansions.set(from, found);
    }
  };
  for (const rule of rules) {
    const sides = rule.split('=>');
    if (sides.length > 2) {
      throw new SearchError('invalid_input', `"${rule}": a rule has at most one =>`);
    }
    if (sides.length === 2) {
      const from = termsOf(sides[0] ?? '', rule);
      const to = termsOf(sides[1] ?? '', rule);
      for (const source of from) {
        for (const target of to) {
          add(source, target);
        }
      }
    } else {
      const set = termsOf(rule, rule);
      if (set.length < 2) {
        throw new SearchError('invalid_input', `"${rule}": a set names at least two words`);
      }
      for (const source of set) {
        for (const target of set) {
          add(source, target);
        }
      }
    }
  }
  return expansions;
}
