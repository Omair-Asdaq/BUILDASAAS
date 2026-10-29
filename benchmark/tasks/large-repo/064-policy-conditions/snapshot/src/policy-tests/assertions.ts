import type { Authorizer } from '../engine/authorizer.js';

/** An expectation about the policy, written by its owners and run in CI: `ada may write design.md`. */
export interface PolicyExpectation {
  readonly principal: string;
  readonly action: string;
  readonly resource: string;
  readonly allowed: boolean;
}

export interface ExpectationResult extends PolicyExpectation {
  readonly actual: boolean;
  readonly reason: string;
}

/** Parses lines like `ada may write design.md` and `cy may not read legal`; `#` starts a comment. */
export function parseExpectations(text: string): PolicyExpectation[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*/, '').trim())
    .filter((line) => line !== '')
    .map((line) => {
      const match = /^(\S+) may (not )?(\S+) (\S+)$/.exec(line);
      if (match === null) {
        throw new Error(`cannot read expectation '${line}'`);
      }
      return { principal: match[1] as string, allowed: match[2] === undefined, action: match[3] as string, resource: match[4] as string };
    });
}

/** The expectations that do not hold. */
export function failingExpectations(authorizer: Authorizer, expectations: readonly PolicyExpectation[]): ExpectationResult[] {
  return expectations
    .map((expectation) => {
      const decision = authorizer.check(expectation.principal, expectation.action, expectation.resource);
      return { ...expectation, actual: decision.allowed, reason: decision.reason };
    })
    .filter((result) => result.actual !== result.allowed);
}
