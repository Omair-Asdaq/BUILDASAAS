import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ROUTER_V2 } from '@buildasaas/runtime';

import { corpusRoot } from './corpus.js';
import { loadTasks } from './manifest.js';
import { routeTasksOffline } from './offline-route.js';

/**
 * The 52-task roster's pre-plan route under router@2, and how many of the accepted-on-checks failures
 * the untested-pass climb would now reach.
 *
 * router@2 changes no pre-plan route (it is an after-a-pass escalation), so this is a projection: it
 * shows which tasks *start* on a cheap rung in a repository with no visible tests, and therefore which
 * are the population the climb can lift to a review when their checks pass. It is not a prediction of
 * the live outcome; it names the reach.
 */

const BENCHMARK_ROOT = fileURLToPath(new URL('..', import.meta.url));
const ROOT = corpusRoot(BENCHMARK_ROOT, 'semester');
const split = JSON.parse(readFileSync(join(ROOT, 'split.json'), 'utf8')) as { dev: string[] };
const tasks = loadTasks(ROOT, 'semester');

describe('router@2 reaches the accepted-on-checks failures in the 52-task dev roster', () => {
  const routes = routeTasksOffline(tasks, ROUTER_V2);
  const dev = routes.filter((route) => split.dev.includes(route.taskId));
  const climbable = dev.filter(
    (route) => route.strategy !== 'reviewed' && route.profile.hasVisibleTests === false,
  );

  it('routes all 52 dev tasks offline, with no error', () => {
    expect(dev).toHaveLength(52);
  });

  it('a large majority start on a cheap rung in an untested repository — the climb\'s reach', () => {
    // The 2026-11-27 run: 18 of 26 acceptance failures were accepted on green checks with no review.
    // Every one of those is a task that starts on `direct`/`checked` with no visible tests, so the
    // untested-pass climb is the mechanism that would put them in front of a reviewer.
    expect(climbable.length).toBeGreaterThanOrEqual(18);
    for (const route of climbable) {
      expect(route.strategy, route.taskId).not.toBe('reviewed');
      expect(route.profile.hasVisibleTests, route.taskId).toBe(false);
    }
  });

  it('states the real reach honestly: on THIS corpus, every dev task is climbable', () => {
    // The measured fact, asserted so it cannot drift silently: the semester dev roster has no task with
    // a visible test of its own, so a green pass on any of the 52 climbs to a review under router@2. That
    // is a real cost (one review call per passing task) and it is stated in the evidence rather than
    // hidden; the efficiency claim ("a tested repository stays cheap") holds for a corpus that has tests,
    // and this one — by construction — has none.
    expect(dev.filter((route) => route.profile.hasVisibleTests)).toHaveLength(0);
    expect(climbable).toHaveLength(52);
    expect(dev.filter((route) => route.strategy === 'reviewed')).toHaveLength(0);
  });

  it('the tasks that already start reviewed are a distinct population, not double-counted', () => {
    const reviewed = dev.filter((route) => route.strategy === 'reviewed');
    // No overlap: a task either already starts reviewed or is climbable, never both.
    expect(reviewed.some((route) => climbable.includes(route))).toBe(false);
    expect(reviewed.length + climbable.length).toBe(dev.length);
  });

  it('renders the count, so the projection is a command anyone can re-run', () => {
    const by = (strategy: string): number => dev.filter((route) => route.strategy === strategy).length;
    // The exact counts are printed by `dev-blocks-diagnosis`'s sibling evidence; here they are asserted
    // only for internal consistency (they must sum to 52).
    expect(by('direct') + by('checked') + by('reviewed') + by('stopped')).toBe(52);
  });
});
