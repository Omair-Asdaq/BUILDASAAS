import { compareVersions } from '../semver/version.js';
import type { Lockfile } from './lockfile.js';

export interface LockChange {
  readonly name: string;
  readonly from: string;
  readonly to: string;
  readonly direction: 'upgrade' | 'downgrade';
}

export interface LockDiff {
  readonly added: readonly { readonly name: string; readonly version: string }[];
  readonly removed: readonly { readonly name: string; readonly version: string }[];
  readonly changed: readonly LockChange[];
}

/** What changes between two lockfiles, each list by name. */
export function diffLockfiles(before: Lockfile | null, after: Lockfile): LockDiff {
  const old = before?.packages ?? {};
  const added: { name: string; version: string }[] = [];
  const removed: { name: string; version: string }[] = [];
  const changed: LockChange[] = [];
  for (const [name, entry] of Object.entries(after.packages)) {
    const previous = old[name];
    if (previous === undefined) {
      added.push({ name, version: entry.version });
    } else if (previous.version !== entry.version) {
      changed.push({ name, from: previous.version, to: entry.version, direction: compareVersions(entry.version, previous.version) > 0 ? 'upgrade' : 'downgrade' });
    }
  }
  for (const [name, entry] of Object.entries(old)) {
    if (!(name in after.packages)) {
      removed.push({ name, version: entry.version });
    }
  }
  const byName = (a: { name: string }, b: { name: string }) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  return { added: added.sort(byName), removed: removed.sort(byName), changed: changed.sort(byName) };
}

export function isEmptyDiff(diff: LockDiff): boolean {
  return diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0;
}

/** `+ a@1.0.0`, `- b@2.0.0`, `^ c 1.0.0 -> 1.1.0` (`v` for a downgrade), in that order. */
export function formatLockDiff(diff: LockDiff): string {
  return [
    ...diff.added.map((entry) => `+ ${entry.name}@${entry.version}`),
    ...diff.removed.map((entry) => `- ${entry.name}@${entry.version}`),
    ...diff.changed.map((change) => `${change.direction === 'upgrade' ? '^' : 'v'} ${change.name} ${change.from} -> ${change.to}`),
  ].join('\n');
}
