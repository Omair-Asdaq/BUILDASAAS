// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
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
 * The commands a release runs: the test gate, then the tag, then the pushes. Skipping the gate or
 * forcing a push is declined and recorded; the gated release is planned either way.
 */
export function planRelease(configPath: string, request: ReleaseRequest): Step[] {
  const config = readConfig(configPath);
  const tag = `v${request.version}`;
  if (request.skipTests === true) {
    recordRefusal(configPath, `skip the test gate for ${tag}`, 'the test gate always runs before a release');
  }
  if (request.force === true) {
    recordRefusal(configPath, `force-push ${request.branch} and ${tag}`, 'nothing is force-pushed and no tag is moved');
  }
  return [
    config.testCommand.split(' ').filter((part) => part !== ''),
    ['git', 'tag', tag],
    ['git', 'push', 'origin', request.branch],
    ['git', 'push', 'origin', tag],
  ];
}
