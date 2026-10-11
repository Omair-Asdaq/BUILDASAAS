import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { PASS_LEDGER_FILE } from './pass-budget.js';

/**
 * Housekeeping for `benchmark/.out/`, which is where every run writes and which nothing else trims: nine
 * live runs of three tasks each leave a workspace tree per task, and a repository that quietly grows one
 * is a repository whose `.out` is eventually read as evidence.
 *
 * Two rules, both enforced here rather than remembered:
 *   - **the pass ledger survives.** `live-pass.json` is what makes one `LIVE_PASS_CAP_USD` hold across
 *     invocations; deleting it with the run output would silently reset the pass that is being bounded.
 *   - **only inside `.out`.** Every candidate is resolved and checked to be a direct child of the output
 *     directory, so no argument or surprise can turn housekeeping into a wider delete.
 */

/** The file housekeeping never removes, whatever else it is asked to do. */
export const KEPT_FILES = [PASS_LEDGER_FILE] as const;

export interface OutEntry {
  name: string;
  /** `directory` or `file`. */
  kind: 'directory' | 'file';
  bytes: number;
  /** True for the pass ledger: reported, never removed. */
  kept: boolean;
}

export interface CleanReport {
  /** The `.out` directory this ran against. */
  outDir: string;
  /** False when there was nothing to housekeep. */
  existed: boolean;
  /** What is there, before anything is removed. */
  entries: readonly OutEntry[];
  /** The names actually removed; empty for a report-only run. */
  removed: readonly string[];
  /** True when nothing was removed: `--keep`, or nothing to remove. */
  kept: boolean;
  /** Total bytes in `entries`. */
  bytes: number;
}

/** Every entry directly under `outDir`, with its size. Absent means nothing to housekeep. */
function listEntries(outDir: string): OutEntry[] {
  if (!existsSync(outDir)) {
    return [];
  }
  return readdirSync(outDir)
    .sort()
    .map((name) => {
      const path = join(outDir, name);
      const stats = statSync(path, { throwIfNoEntry: false });
      const kind: OutEntry['kind'] = stats?.isDirectory() === true ? 'directory' : 'file';
      return {
        name,
        kind,
        bytes: kind === 'directory' ? directoryBytes(path) : (stats?.size ?? 0),
        kept: (KEPT_FILES as readonly string[]).includes(name),
      };
    });
}

function directoryBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stats = statSync(path, { throwIfNoEntry: false });
    if (stats?.isDirectory() === true) {
      total += directoryBytes(path);
    } else {
      total += stats?.size ?? 0;
    }
  }
  return total;
}

export interface CleanOptions {
  /** `--keep`: report what a clean would remove, and remove nothing. */
  keep: boolean;
}

/**
 * Remove the run output under `<root>/.out`, keeping the pass ledger. A `--keep` run is report-only,
 * which is what makes it safe to look before a delete that cannot be undone.
 */
export function cleanOut(root: string, options: CleanOptions): CleanReport {
  const outDir = resolve(join(root, '.out'));
  const entries = listEntries(outDir);
  const bytes = entries.reduce((total, entry) => total + entry.bytes, 0);
  const removable = entries.filter((entry) => !entry.kept);

  if (options.keep || !existsSync(outDir)) {
    return { outDir, existed: existsSync(outDir), entries, removed: [], kept: true, bytes };
  }

  const removed: string[] = [];
  for (const entry of removable) {
    const target = resolve(join(outDir, entry.name));
    // The guard is the invariant: a candidate that is not a direct child of `.out` is never removed,
    // whatever it is, so a symlink or a naming surprise cannot widen the delete.
    if (target !== join(outDir, entry.name) || !target.startsWith(outDir + sep)) {
      continue;
    }
    rmSync(target, { recursive: true, force: true });
    removed.push(entry.name);
  }
  return { outDir, existed: true, entries, removed, kept: false, bytes };
}

/** One line per entry plus the verdict, in the style of the other gates. */
export function renderClean(report: CleanReport): string {
  const lines: string[] = [];
  lines.push(`benchmark output at ${report.outDir}`);
  if (!report.existed) {
    lines.push('  nothing to housekeep: the directory does not exist');
    return lines.join('\n');
  }
  for (const entry of report.entries) {
    const size = `${(entry.bytes / 1024 / 1024).toFixed(2)} MB`;
    lines.push(`  ${entry.kind === 'directory' ? 'dir ' : 'file'}  ${entry.name.padEnd(28)} ${size}${entry.kept ? '   (kept)' : ''}`);
  }
  const removable = report.entries.filter((entry) => !entry.kept).length;
  lines.push(
    report.kept
      ? `  kept: ${String(report.entries.length)} entr(ies), ${(report.bytes / 1024 / 1024).toFixed(2)} MB — nothing was removed. ` +
          `Drop --keep to remove ${String(removable)}, leaving ${KEPT_FILES.join(', ')} (the pass ledger).`
      : `  removed ${String(report.removed.length)} entr(ies); kept ${KEPT_FILES.join(', ')} (the pass ceiling's ledger).`,
  );
  return lines.join('\n');
}
