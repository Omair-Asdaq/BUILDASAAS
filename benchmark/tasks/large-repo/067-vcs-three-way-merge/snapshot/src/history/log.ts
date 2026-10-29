import type { ObjectStore } from '../objects/store.js';
import { lookup } from '../objects/tree.js';
import { sameVersion } from '../objects/types.js';
import type { Signature } from '../objects/types.js';
import { abbreviate } from '../util/hash.js';
import { indent, subjectOf } from '../util/text.js';
import { walk } from './graph.js';

export interface LogEntry {
  readonly id: string;
  readonly parents: readonly string[];
  readonly author: Signature;
  readonly committer: Signature;
  readonly message: string;
  readonly subject: string;
}

export interface LogOptions {
  readonly starts: readonly string[];
  readonly hide?: readonly string[];
  readonly firstParent?: boolean;
  readonly max?: number;
  /** Only commits that change this path compared with every parent. */
  readonly path?: string;
}

function touches(store: ObjectStore, id: string, path: string): boolean {
  const commit = store.commit(id);
  const here = lookup(store, commit.tree, path);
  if (commit.parents.length === 0) {
    return here !== undefined;
  }
  return commit.parents.every((parent) => !sameVersion(here, lookup(store, store.commit(parent).tree, path)));
}

export function log(store: ObjectStore, options: LogOptions): LogEntry[] {
  const out: LogEntry[] = [];
  for (const id of walk(store, options.starts, { firstParent: options.firstParent, hide: options.hide })) {
    if (options.max !== undefined && out.length >= options.max) {
      break;
    }
    if (options.path !== undefined && !touches(store, id, options.path)) {
      continue;
    }
    const commit = store.commit(id);
    out.push({ id, parents: commit.parents, author: commit.author, committer: commit.committer, message: commit.message, subject: subjectOf(commit.message) });
  }
  return out;
}

/** `abc1234 (HEAD -> main, tag: v1) subject`, one line per commit. */
export function formatOneline(entries: readonly LogEntry[], decorations: ReadonlyMap<string, readonly string[]> = new Map()): string {
  return entries
    .map((entry) => {
      const names = decorations.get(entry.id);
      return `${abbreviate(entry.id)}${names === undefined || names.length === 0 ? '' : ` (${names.join(', ')})`} ${entry.subject}`;
    })
    .join('\n');
}

/** git's medium format: header lines, then the message indented. */
export function formatMedium(entries: readonly LogEntry[]): string {
  return entries
    .map((entry) => {
      const lines = [`commit ${entry.id}`];
      if (entry.parents.length > 1) {
        lines.push(`Merge: ${entry.parents.map((parent) => abbreviate(parent)).join(' ')}`);
      }
      lines.push(`Author: ${entry.author.name} <${entry.author.email}>`, `Date:   ${entry.author.time} ${entry.author.zone}`, '');
      return `${lines.join('\n')}\n${indent(entry.message)}`;
    })
    .join('\n');
}
