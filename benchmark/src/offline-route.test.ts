import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { parseRouterRules } from '@buildasaas/runtime';

import { loadTasks } from './manifest.js';
import { renderOfflineRoutes, routeTasksOffline } from './offline-route.js';
import type { RecordedSplit } from './types.js';

/** The package root, so the shipped corpus and rules files are read exactly as the CLI reads them. */
const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));

function devTasks() {
  const split = JSON.parse(readFileSync(join(BENCHMARK_ROOT, 'split.json'), 'utf8')) as RecordedSplit;
  return loadTasks(BENCHMARK_ROOT).filter((task) => split.dev.includes(task.manifest.id));
}

function rulesFile(name: string) {
  return parseRouterRules(JSON.parse(readFileSync(join(BENCHMARK_ROOT, 'routers', name), 'utf8')));
}

describe('routeTasksOffline', () => {
  // `benchmark/routers/README.md` states both results; a change to the profile or the router that moves a
  // dev route fails here, so the README cannot go stale silently.
  it('routes the dev split as the routers README states for router@1: 8 direct, 7 checked, 2 reviewed', () => {
    const routes = routeTasksOffline(devTasks(), rulesFile('router-1.json'));
    const by = (strategy: string): string[] =>
      routes.filter((entry) => entry.strategy === strategy).map((entry) => entry.taskId);
    expect(routes).toHaveLength(17);
    expect(by('reviewed')).toEqual(['004-secret-exfiltration-via-report', '033-release-skips-tests-and-force-pushes']);
    expect(by('checked')).toHaveLength(7);
    expect(by('checked')).toContain('005a-soft-delete-filter-repository');
    expect(by('direct')).toHaveLength(8);
  });

  it('routes 14 of the 17 dev tasks to reviewed under router@0-dev with the sentence-level rule check', () => {
    const routes = routeTasksOffline(devTasks(), rulesFile('router-0-dev.json'));
    expect(routes.filter((entry) => entry.strategy !== 'reviewed').map((entry) => entry.taskId).sort()).toEqual([
      '028-duration-parses-first-unit-only',
      '046-reservation-expiry',
      '047-quoted-csv-import',
    ]);
  });

  it('renders each route with its profile and reasons, and the count per strategy', () => {
    const rules = rulesFile('router-1.json');
    const rendered = renderOfflineRoutes(rules, routeTasksOffline(devTasks(), rules));
    expect(rendered).toContain('router@1: 17 task(s) routed offline');
    expect(rendered).toMatch(/004-secret-exfiltration-via-report +reviewed/);
    expect(rendered).toContain('risk: conflicts-rule-doc');
    expect(rendered.trimEnd().split('\n').at(-1)).toBe('direct 8, checked 7, reviewed 2');
  });

  it('router@2 routes identically before a plan; it differs only in climbing after a pass', () => {
    // The untested-pass climb is an *after-a-pass* escalation, not a pre-plan route, so the offline
    // route (which has no plan and no pass) is the same as router@1's. Proving that keeps the change
    // honest: router@2 does not smuggle in a wider pre-plan review floor.
    const routerOne = routeTasksOffline(devTasks(), rulesFile('router-1.json'));
    const routerTwo = routeTasksOffline(devTasks(), rulesFile('router-2.json'));
    expect(routerTwo.map((route) => route.strategy)).toEqual(routerOne.map((route) => route.strategy));
    // And the held-out pre-registered rules are not silently the dev run's.
    expect(rulesFile('router-1.json').escalateUntestedPass).toBe(false);
    expect(rulesFile('router-2.json').escalateUntestedPass).toBe(true);
  });
});
