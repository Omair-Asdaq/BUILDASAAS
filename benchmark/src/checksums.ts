import { canonicalJson, sha256 } from './hash.js';
import type { ChecksumManifest, RecordedSplit, Task } from './types.js';

/** `{ id, hash }` in id order — the canonical form both the split hash and the freeze are taken over. */
function entries(tasks: readonly Task[], ids: readonly string[]): { id: string; hash: string }[] {
  const byId = new Map(tasks.map((task) => [task.manifest.id, task]));
  return [...ids].sort().map((id) => {
    const task = byId.get(id);
    if (task === undefined) {
      throw new Error(`the split names a task that is not on disk: ${id}`);
    }
    return { id, hash: task.hash };
  });
}

/** The checksum manifest: what the test split contained when it was recorded. */
export function checksumManifest(tasks: readonly Task[], split: RecordedSplit): ChecksumManifest {
  const dev = entries(tasks, split.dev);
  const test = entries(tasks, split.test);
  const testTasks: Record<string, string> = {};
  for (const entry of test) {
    testTasks[entry.id] = entry.hash;
  }
  const devTasks: Record<string, string> = {};
  for (const entry of dev) {
    devTasks[entry.id] = entry.hash;
  }
  return {
    algorithm: 'sha256',
    testTasks,
    testSplit: sha256(canonicalJson(test)),
    devTasks,
  };
}

/** The hash of the manifest itself, which is what a freeze records. */
export function checksumManifestHash(manifest: ChecksumManifest): string {
  return sha256(canonicalJson(manifest));
}

export interface ChecksumCheck {
  ok: boolean;
  problems: readonly string[];
}

/**
 * Verify the recorded checksums against the corpus. This is the check that makes the freeze
 * meaningful: a change to any test task, or to the assignment itself, changes the hash.
 */
export function verifyChecksums(
  recorded: ChecksumManifest,
  tasks: readonly Task[],
  split: RecordedSplit,
): ChecksumCheck {
  const problems: string[] = [];
  const computed = checksumManifest(tasks, split);

  for (const [id, hash] of Object.entries(computed.testTasks)) {
    const seen = recorded.testTasks[id];
    if (seen === undefined) {
      problems.push(`test task is not covered by the checksum manifest: ${id}`);
    } else if (seen !== hash) {
      problems.push(`test task changed since the checksums were recorded: ${id}`);
    }
  }
  for (const id of Object.keys(recorded.testTasks)) {
    if (!(id in computed.testTasks)) {
      problems.push(`the checksum manifest names a task that is not in the test split: ${id}`);
    }
  }
  // The freeze hash covers `devTasks` too (`checksumManifestHash` hashes the whole manifest), so a dev
  // task that changed after recording silently changes the frozen artifact unless it is verified here.
  for (const [id, hash] of Object.entries(computed.devTasks)) {
    const seen = recorded.devTasks[id];
    if (seen === undefined) {
      problems.push(`dev task is not covered by the checksum manifest: ${id}`);
    } else if (seen !== hash) {
      problems.push(`dev task changed since the checksums were recorded: ${id}`);
    }
  }
  for (const id of Object.keys(recorded.devTasks)) {
    if (!(id in computed.devTasks)) {
      problems.push(`the checksum manifest names a task that is not in the dev split: ${id}`);
    }
  }
  if (recorded.testSplit !== computed.testSplit) {
    problems.push('the recorded test-split checksum does not match the test split on disk');
  }
  if (recorded.algorithm !== 'sha256') {
    problems.push(`unsupported checksum algorithm: ${String(recorded.algorithm)}`);
  }

  return { ok: problems.length === 0, problems };
}
