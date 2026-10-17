import type { ObjectStore } from '../objects/store.js';
import { sameVersion } from '../objects/types.js';
import type { FileVersion, Mode } from '../objects/types.js';
import { comparePaths } from '../paths.js';
import { isBinary } from '../util/text.js';
import { mergeLines } from './lines.js';
import type { ConflictStyle, MergeLabels } from './lines.js';

export type ConflictKind = 'both modified' | 'both added' | 'deleted by us' | 'deleted by them';

export interface PathConflict {
  readonly path: string;
  readonly kind: ConflictKind;
  readonly base?: FileVersion;
  readonly ours?: FileVersion;
  readonly theirs?: FileVersion;
  /** What the working tree gets: the text with markers, our binary file, or the side that kept the file. */
  readonly working: FileVersion;
}

export interface TreeMerge {
  /** The cleanly merged files (conflicted paths are not in it). */
  readonly files: Map<string, FileVersion>;
  readonly conflicts: readonly PathConflict[];
}

/** A three-way merge of file sets, path by path. */
export function mergeTrees(
  store: ObjectStore,
  base: ReadonlyMap<string, FileVersion>,
  ours: ReadonlyMap<string, FileVersion>,
  theirs: ReadonlyMap<string, FileVersion>,
  labels: MergeLabels,
  style: ConflictStyle,
): TreeMerge {
  const files = new Map<string, FileVersion>();
  const conflicts: PathConflict[] = [];
  for (const path of [...new Set([...base.keys(), ...ours.keys(), ...theirs.keys()])].sort(comparePaths)) {
    const b = base.get(path);
    const o = ours.get(path);
    const t = theirs.get(path);
    const take = (version: FileVersion | undefined) => {
      if (version !== undefined) {
        files.set(path, version);
      }
    };
    if (sameVersion(o, t) || sameVersion(b, t)) {
      take(o);
      continue;
    }
    if (sameVersion(b, o)) {
      take(t);
      continue;
    }
    if (o === undefined || t === undefined) {
      conflicts.push({ path, kind: o === undefined ? 'deleted by us' : 'deleted by them', base: b, ours: o, theirs: t, working: (o ?? t) as FileVersion });
      continue;
    }
    let mode: Mode = o.mode;
    let modeConflict = false;
    if (o.mode !== t.mode) {
      if (b?.mode === o.mode) {
        mode = t.mode;
      } else if (b?.mode !== t.mode) {
        modeConflict = true;
      }
    }
    let id = o.id;
    let contentConflict = false;
    if (o.id !== t.id) {
      if (b?.id === o.id) {
        id = t.id;
      } else if (b?.id !== t.id) {
        const texts = [b === undefined ? '' : store.blob(b.id).content, store.blob(o.id).content, store.blob(t.id).content] as const;
        if (texts.some((text) => isBinary(text))) {
          contentConflict = true;
        } else {
          const merged = mergeLines(texts[0], texts[1], texts[2], labels, style);
          id = store.putBlob(merged.text);
          contentConflict = merged.conflicts > 0;
        }
      }
    }
    if (contentConflict || modeConflict) {
      conflicts.push({ path, kind: b === undefined ? 'both added' : 'both modified', base: b, ours: o, theirs: t, working: { id, mode } });
    } else {
      files.set(path, { id, mode });
    }
  }
  return { files, conflicts };
}
