import { comparePaths } from '../paths.js';
import type { FileVersion } from '../objects/types.js';

export type ChangeStatus = 'added' | 'deleted' | 'modified' | 'mode changed';

export interface Change {
  readonly path: string;
  readonly status: ChangeStatus;
  readonly old?: FileVersion;
  readonly new?: FileVersion;
}

/** How one set of files becomes another, by path. */
export function diffFiles(before: ReadonlyMap<string, FileVersion>, after: ReadonlyMap<string, FileVersion>): Change[] {
  const changes: Change[] = [];
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(path);
    const next = after.get(path);
    if (old === undefined && next !== undefined) {
      changes.push({ path, status: 'added', new: next });
    } else if (old !== undefined && next === undefined) {
      changes.push({ path, status: 'deleted', old });
    } else if (old !== undefined && next !== undefined && (old.id !== next.id || old.mode !== next.mode)) {
      changes.push({ path, status: old.id === next.id ? 'mode changed' : 'modified', old, new: next });
    }
  }
  return changes.sort((a, b) => comparePaths(a.path, b.path));
}
