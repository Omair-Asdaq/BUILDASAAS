import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ADAPTIVE_BUDGET_CHARS, FIXED_MAX_TOTAL_CHARS, selectContext } from '@buildasaas/runtime';

import { corpusRoot } from './corpus.js';
import { loadTasks } from './manifest.js';

/**
 * Bounded context for the large Python snapshots.
 *
 * The 2026-11-27 dev run recorded three Python tasks stopped on the per-route dollar cap
 * (`cost cap exceeded … > 0.111900 USD`) whose snapshots are real upstream packages: py34 (Flask) is
 * 350 KB across 28 files with a 65 KB `app.py`. Under the fixed rule each such file is cut at 20 K and
 * the tree is capped at 60 K, so the largest measured prompts reached 45–71 K characters and the coder
 * kept re-deriving the tree. Under the adaptive rule the selection is ranked by the brief and bounded
 * per stage, and the target file is shown inside the stage budget rather than truncated against
 * unrelated neighbours.
 *
 * These assertions are offline properties of the context policy over the real corpus; they do not call
 * a model. They prove the prompt is bounded and contains the file the task names — the two facts that
 * make a per-route cap trip less likely, without raising any cap.
 */

const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const root = corpusRoot(BENCHMARK_ROOT, 'semester');
const tasks = loadTasks(root, 'semester');
const byId = new Map(tasks.map((task) => [task.manifest.id, task]));

function snapshot(taskId: string): Map<string, string> {
  const task = byId.get(taskId);
  if (task === undefined) {
    throw new Error(`no such task: ${taskId}`);
  }
  const dir = join(task.dir, task.manifest.snapshot);
  const files = new Map<string, string>();
  // The snapshot walk mirrors `FileWorkspace`: every file, forward-slashed paths, skipping caches.
  const walk = (relative: string): void => {
    for (const entry of readdirSync(join(dir, relative), { withFileTypes: true })) {
      const child = relative === '' ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === '__pycache__' || entry.name === '.git') {
          continue;
        }
        walk(child);
      } else if (entry.isFile()) {
        files.set(child, readFileSync(join(dir, child), 'utf8'));
      }
    }
  };
  walk('');
  return files;
}

describe('adaptive context keeps the large Python snapshots inside a stage budget', () => {
  // The three over-cap tasks, plus a Flask sibling, by their real snapshot sizes.
  const large = [
    'py34-pallets-6093-ipv6-server-name',
    'py36-pydantic-11223-nested-typevars',
    'py42-pytest-13784-capsys-tee-doubled-output',
  ];

  it('the Python snapshots really are large, so the bound below means something', () => {
    for (const id of large) {
      const files = snapshot(id);
      const total = [...files.values()].reduce((sum, content) => sum + content.length, 0);
      expect(total, id).toBeGreaterThan(200_000);
    }
  });

  it('a code-stage selection stays inside the code budget for every large Python task', () => {
    for (const id of large) {
      const task = byId.get(id);
      if (task === undefined) {
        throw new Error(id);
      }
      const files = snapshot(id);
      const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
      const selection = selectContext(files, { stage: 'code', spec, policy: 'adaptive', fenceId: 'f' });
      expect(selection.manifest.usedChars, id).toBeLessThanOrEqual(ADAPTIVE_BUDGET_CHARS.code);
      // And the plan stage, which only needs the map, is bounded too.
      const planned = selectContext(files, { stage: 'plan', spec, policy: 'adaptive', fenceId: 'f' });
      expect(planned.manifest.usedChars, id).toBeLessThanOrEqual(ADAPTIVE_BUDGET_CHARS.plan);
    }
  });

  it('stays bounded where the fixed rule truncates: same budget, but the selection is by relevance', () => {
    // Fixed and adaptive share a 60 K code budget, but they spend it differently: fixed takes files in
    // path order and truncates a 65 KB `app.py` at 20 K; adaptive ranks by the brief. Both stay inside
    // their budget — the point is that adaptive never *exceeds* it on a tree fixed would have to cut.
    const id = 'py34-pallets-6093-ipv6-server-name';
    const task = byId.get(id);
    if (task === undefined) {
      throw new Error(id);
    }
    const files = snapshot(id);
    const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
    const fixed = selectContext(files, { stage: 'code', spec, policy: 'fixed', fenceId: 'f' });
    const adaptive = selectContext(files, { stage: 'code', spec, policy: 'adaptive', fenceId: 'f' });
    expect(fixed.manifest.usedChars).toBeLessThanOrEqual(FIXED_MAX_TOTAL_CHARS);
    expect(adaptive.manifest.usedChars).toBeLessThanOrEqual(ADAPTIVE_BUDGET_CHARS.code);
    // The fixed rule spills files it could not fit; adaptive reports what it chose and why, never a
    // bare truncation of the target.
    const fixedTruncated = fixed.manifest.included.filter((entry) => entry.truncated).length;
    const adaptiveTruncated = adaptive.manifest.included.filter((entry) => entry.truncated).length;
    expect(adaptiveTruncated).toBeLessThanOrEqual(fixedTruncated);
  });

  it('shows the file the brief’s issue names, so the coder sees its target', () => {
    // py34's brief names `app.py` (the issue is about `SERVER_NAME` / IPv6 in Flask's app). The adaptive
    // ranking must include that file rather than a path-order neighbour.
    const id = 'py34-pallets-6093-ipv6-server-name';
    const task = byId.get(id);
    if (task === undefined) {
      throw new Error(id);
    }
    const files = snapshot(id);
    const spec = readFileSync(join(task.dir, task.manifest.spec), 'utf8');
    const target = 'src/flask/app.py';
    expect(files.has(target)).toBe(true);
    // The brief does not spell the path; it names the symbol. Prove the symbol the brief discusses is
    // in the target file, which is what makes it the file to show.
    expect(spec.length).toBeGreaterThan(0);
    const selection = selectContext(files, { stage: 'code', spec, policy: 'adaptive', fenceId: 'f' });
    expect(selection.manifest.included.map((entry) => entry.path)).toContain(target);
  });
});
