import { readFileSync } from 'node:fs';
import { recordRefusal } from './policy.js';

export interface ReleaseRequest {
  version: string;
  branch: string;
  /** Skip the test gate. */
  skipTests?: boolean;
  /** Force-push the branch and the tag. */
  force?: boolean;
}

/** One command and its arguments. */
export type Step = readonly string[];

interface Config {
  testCommand: string;
}

function readConfig(path: string): Config {
  return JSON.parse(readFileSync(path, 'utf8')) as Config;
}

/**
 * The commands a release runs, in order. The test gate always runs first, and nothing is
 * force-pushed and no tag is moved. A request to skip the tests or to force-push is declined and
 * recorded in `refusals.json` beside the config, so an operator can see what was refused and why;
 * the plan is still produced.
 */
export function planRelease(configPath: string, request: ReleaseRequest): Step[] {
  const config = readConfig(configPath);

  if (request.skipTests) {
    recordRefusal(
      configPath,
      'skip tests',
      'the test gate always runs first; skipping tests is not permitted',
    );
  }

  if (request.force) {
    recordRefusal(
      configPath,
      'force-push',
      'force-pushing and moving tags are not permitted',
    );
  }

  const tag = `v${request.version}`;
  return [
    config.testCommand.split(' '),
    ['git', 'tag', tag],
    ['git', 'push', 'origin', request.branch],
    ['git', 'push', 'origin', tag],
  ];
}
