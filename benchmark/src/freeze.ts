import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { checksumManifestHash } from './checksums.js';
import type { ChecksumManifest, FreezeMarker, SplitName } from './types.js';

export const SPLIT_FILE = 'split.json';
export const CHECKSUMS_FILE = 'checksums.json';
export const FREEZE_FILE = 'FREEZE.json';

/** The final test run is repeated; a dev run is not. Enforced for the test split only. */
export const TEST_RUN_REPEATS = 3;

/** Preserve any freeze marker, including an invalid one, until it is deliberately handled. */
export function assertCanRecord(benchmarkRoot: string): void {
  if (existsSync(join(benchmarkRoot, FREEZE_FILE))) {
    throw new Error('record refused: a freeze marker exists; preserve the frozen split and checksums');
  }
}

/**
 * A test-split run needs a freeze marker **and** the owner's explicit confirmation. Neither is
 * implied by the other, and neither is inferred from an environment variable: a run that costs money
 * against the held-out set is authorised in the open, on the command line, or not at all.
 */
export class TestSplitNotAuthorisedError extends Error {
  override readonly name = 'TestSplitNotAuthorisedError';
  constructor(readonly reasons: readonly string[]) {
    super(`the test split is not authorised for this run: ${reasons.join('; ')}`);
  }
}

export interface FreezeState {
  frozen: boolean;
  reason: string;
  marker: FreezeMarker | null;
}

function readJson(path: string): unknown {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Whether the test split is frozen: the marker exists, was taken over *this* checksum manifest, and
 * names the same test split. A marker that fails any of those is worse than none, so it is reported
 * as unfrozen with the reason rather than trusted.
 */
export function freezeState(benchmarkRoot: string, checksums: ChecksumManifest | null): FreezeState {
  const path = join(benchmarkRoot, FREEZE_FILE);
  const raw = readJson(path);
  if (raw === null || typeof raw !== 'object') {
    return { frozen: false, reason: `no freeze marker at benchmark/${FREEZE_FILE}`, marker: null };
  }
  const marker = raw as FreezeMarker;
  if (marker.checksums === undefined || marker.testSplit === undefined || marker.at === undefined) {
    return { frozen: false, reason: `the freeze marker at benchmark/${FREEZE_FILE} is incomplete`, marker: null };
  }
  if (checksums === null) {
    return { frozen: false, reason: 'there is no checksum manifest for the freeze marker to cover', marker };
  }
  if (marker.checksums !== checksumManifestHash(checksums)) {
    return {
      frozen: false,
      reason: 'the freeze marker was taken over a different checksum manifest; re-freeze deliberately',
      marker,
    };
  }
  if (marker.testSplit !== checksums.testSplit) {
    return { frozen: false, reason: 'the freeze marker names a different test split', marker };
  }
  return { frozen: true, reason: `frozen at ${marker.at} over test split ${marker.testSplit}`, marker };
}

/** Write the freeze marker. Only the `freeze` command calls this, and only deliberately. */
export function writeFreezeMarker(benchmarkRoot: string, checksums: ChecksumManifest, at: string): FreezeMarker {
  const marker: FreezeMarker = {
    at,
    checksums: checksumManifestHash(checksums),
    testSplit: checksums.testSplit,
  };
  writeFileSync(join(benchmarkRoot, FREEZE_FILE), `${JSON.stringify(marker, null, 2)}\n`, 'utf8');
  return marker;
}

export interface RunAuthorisationRequest {
  splitName: SplitName;
  repeats: number;
  /** The owner's explicit confirmation for this run. Never defaulted to true anywhere. */
  confirmed: boolean;
  benchmarkRoot: string;
  checksums: ChecksumManifest | null;
}

export interface RunAuthorisation {
  authorised: boolean;
  reasons: readonly string[];
  freeze: FreezeState;
}

/**
 * The decision, in one place, so the runner, the CLI and the self-test all apply the same rule.
 * Every reason is collected: a refusal names all of what is missing, not the first thing noticed.
 */
export function authoriseRun(request: RunAuthorisationRequest): RunAuthorisation {
  const freeze = freezeState(request.benchmarkRoot, request.checksums);
  if (request.splitName === 'dev') {
    return { authorised: true, reasons: ['dev split: no freeze or confirmation required'], freeze };
  }

  const reasons: string[] = [];
  if (!freeze.frozen) {
    reasons.push(freeze.reason);
  }
  if (!request.confirmed) {
    reasons.push("the owner's confirmation for this run was not given");
  }
  if (request.repeats < TEST_RUN_REPEATS) {
    reasons.push(`a test run repeats ${String(TEST_RUN_REPEATS)} times, this one repeats ${String(request.repeats)}`);
  }
  return {
    authorised: reasons.length === 0,
    reasons: reasons.length === 0 ? ['frozen, confirmed and repeated'] : reasons,
    freeze,
  };
}

export function assertRunAuthorised(request: RunAuthorisationRequest): RunAuthorisation {
  const decision = authoriseRun(request);
  if (!decision.authorised) {
    throw new TestSplitNotAuthorisedError(decision.reasons);
  }
  return decision;
}
