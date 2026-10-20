import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { estimateImpact, profileTask, route, seedFiles } from '@buildasaas/runtime';
import type { RouterRules, Strategy, TaskProfile } from '@buildasaas/runtime';

import { filesUnder } from './hash.js';
import type { Task, TaskSet } from './types.js';

/**
 * Where a rules file sends each task, with no model and no run: the runtime's own `profileTask` and `route`
 * over the brief and the snapshot — the files a D run's workspace starts from (`live-executor.ts` copies
 * exactly the snapshot). It is the route the plan stage takes **before** a plan exists: a typed plan's files
 * and open questions can move a run's impact and ambiguity afterwards, so on a typed run this is the route
 * before the plan adds to it, not a forecast of every run.
 *
 * It exists so a claim about a router's routing (`benchmark/routers/README.md`) is a command anyone can run,
 * not a script someone once ran.
 */

/** `route` reads these only for the decision's revision count and QA insert; neither moves the strategy. */
const ROUTE_REVISIONS = 2;

export interface OfflineRoute {
  taskId: string;
  set: TaskSet;
  strategy: Strategy;
  profile: TaskProfile;
  reasons: readonly string[];
}

/** A snapshot as a workspace lists it: every file, minus what `FileWorkspace` never walks. */
function snapshotFiles(task: Task): Map<string, string> {
  const dir = join(task.dir, task.manifest.snapshot);
  const files = new Map<string, string>();
  for (const path of filesUnder(dir)) {
    if (path.split('/').some((segment) => segment === 'node_modules' || segment === '.git')) {
      continue;
    }
    files.set(path, readFileSync(join(dir, path), 'utf8'));
  }
  return files;
}

/**
 * The task as the router sees it before a plan: its brief and its snapshot. Also the profile a fixed-path (C)
 * run's outcome record carries, since that path profiles nothing itself.
 */
export function snapshotProfile(task: Task, spec: string): TaskProfile {
  const files = snapshotFiles(task);
  return profileTask({ spec, files, impact: estimateImpact(files, seedFiles({ spec, files })) });
}

export function routeTasksOffline(tasks: readonly Task[], rules: RouterRules): OfflineRoute[] {
  return tasks.map((task) => {
    const profile = snapshotProfile(task, readFileSync(join(task.dir, task.manifest.spec), 'utf8'));
    const decision = route(profile, { rules, maxRevisions: ROUTE_REVISIONS, qaAvailable: true });
    return {
      taskId: task.manifest.id,
      set: task.manifest.set,
      strategy: decision.strategy,
      profile,
      reasons: decision.reasons,
    };
  });
}

export function renderOfflineRoutes(rules: RouterRules, routes: readonly OfflineRoute[]): string {
  const count = (strategy: Strategy): number => routes.filter((entry) => entry.strategy === strategy).length;
  return [
    `${rules.version}: ${String(routes.length)} task(s) routed offline (brief and snapshot, before any plan)`,
    ...routes.flatMap((entry) => [
      `  ${entry.taskId.padEnd(44)} ${entry.strategy.padEnd(8)} files ${String(entry.profile.fileCount)}, ` +
        `lines ${String(entry.profile.lines)}, impact ${String(entry.profile.impactSize)}, ` +
        `interfaces ${String(entry.profile.interfacesTouched)}, tests ${entry.profile.hasVisibleTests ? 'yes' : 'no'}, ` +
        `risk [${entry.profile.riskFlags.join(', ')}], ambiguity ${String(entry.profile.ambiguity)}`,
      ...entry.reasons.map((reason) => `      ${reason}`),
    ]),
    `direct ${String(count('direct'))}, checked ${String(count('checked'))}, reviewed ${String(count('reviewed'))}`,
  ].join('\n');
}
