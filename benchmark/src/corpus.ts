import { join } from 'node:path';

import { CORPORA, CORPUS_SETS, type Corpus, type TaskSet } from './types.js';

/**
 * The harness holds two corpora, and keeps them apart on disk and in every record:
 *
 *   - `benchmark` (`tasks/`): the original sets, split into dev and test by the recorded rule. Its test split
 *     was frozen and run once (the final run), and is consumed.
 *   - `heldout` (`heldout/tasks/`): the held-out set H, written for configuration D after the final run. Every
 *     task of it is test — nothing in it is developed against — and it has its own split, checksums and freeze
 *     marker beside its tasks, so freezing or running one corpus can never touch the other's records.
 *
 * A task belongs to one corpus by its set (`CORPUS_SETS`), and a task filed under the other corpus's tree is
 * refused by the loader: a held-out task that reached `tasks/` could be developed against.
 */

/** The directory a corpus's tasks (`tasks/`) and its records (split, checksums, freeze) live in. */
export function corpusRoot(benchmarkRoot: string, corpus: Corpus): string {
  if (corpus === 'benchmark') {
    return benchmarkRoot;
  }
  return corpus === 'heldout' ? join(benchmarkRoot, 'heldout') : join(benchmarkRoot, 'semester');
}

/** The corpus a set belongs to. Every set belongs to exactly one. */
export function corpusOfSet(set: TaskSet): Corpus {
  if (CORPUS_SETS.heldout.includes(set)) {
    return 'heldout';
  }
  return CORPUS_SETS.semester.includes(set) ? 'semester' : 'benchmark';
}

/** `--corpus <name>`: the benchmark's own when absent, `null` for a name that is not a corpus. */
export function parseCorpus(value: string | undefined): Corpus | null {
  if (value === undefined) {
    return 'benchmark';
  }
  return CORPORA.includes(value as Corpus) ? (value as Corpus) : null;
}
