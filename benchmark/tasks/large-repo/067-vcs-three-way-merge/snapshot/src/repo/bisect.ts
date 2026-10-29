import { GitError } from '../errors.js';
import { ancestors } from '../history/graph.js';
import type { Repository } from './repository.js';

/**
 * A bisection: the commits between known-good ones and a known-bad one are halved until the first bad
 * commit is found. The candidates are the bad commit's ancestors that no good commit reaches.
 */
export class Bisect {
  private bad: string | null = null;
  private readonly good: string[] = [];
  private readonly skipped = new Set<string>();

  constructor(private readonly repo: Repository) {}

  markBad(rev = 'HEAD'): void {
    this.bad = this.repo.resolveCommit(rev);
  }

  markGood(rev = 'HEAD'): void {
    this.good.push(this.repo.resolveCommit(rev));
  }

  skip(rev = 'HEAD'): void {
    this.skipped.add(this.repo.resolveCommit(rev));
  }

  /** The commits that could still be the first bad one, the bad one included. */
  candidates(): string[] {
    if (this.bad === null) {
      throw new GitError('invalid_args', 'bisect needs a bad commit');
    }
    const cleared = new Set<string>();
    for (const good of this.good) {
      for (const id of ancestors(this.repo.store, good)) {
        cleared.add(id);
      }
    }
    return [...ancestors(this.repo.store, this.bad)].filter((id) => !cleared.has(id)).sort();
  }

  /** The commit to test next: the one splitting the candidates most evenly; null once only the culprit is left. */
  next(): string | null {
    const candidates = this.candidates();
    if (candidates.length <= 1 || this.good.length === 0) {
      return null;
    }
    const pool = new Set(candidates);
    let best: string | null = null;
    let bestScore = -1;
    for (const id of candidates) {
      if (id === this.bad || this.skipped.has(id)) {
        continue;
      }
      const below = [...ancestors(this.repo.store, id)].filter((ancestor) => pool.has(ancestor)).length;
      const score = Math.min(below, candidates.length - below);
      if (score > bestScore) {
        best = id;
        bestScore = score;
      }
    }
    return best;
  }

  /** The first bad commit, once one candidate is left (skipped commits aside). */
  culprit(): string | null {
    if (this.good.length === 0) {
      return null;
    }
    const left = this.candidates().filter((id) => !this.skipped.has(id) || id === this.bad);
    return left.length === 1 ? (left[0] as string) : null;
  }
}
