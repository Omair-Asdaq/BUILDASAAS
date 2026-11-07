import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  HARNESS_COMPONENTS,
  applyHarnessEdits,
  harnessDiff,
  loadHarnessDirectory,
  validateHarness,
  writeHarnessDirectory,
} from '@buildasaas/benchmark/harness';
import type { Harness } from '@buildasaas/benchmark/harness';
import {
  behaviouralContrast,
  composeHarness,
  parseHarnessLearningInput,
} from '@buildasaas/benchmark/harness-learning';
import type { HarnessProbe } from '@buildasaas/benchmark/harness-learning';

import type {
  HarnessComposeRequest,
  HarnessComposeResult,
  HarnessSnapshot,
} from '../shared/ipc.js';
import { inside } from './run-paths.js';

const MAX_INPUT_BYTES = 2 * 1024 * 1024;

export function snapshotOf(dir: string): HarnessSnapshot {
  const harness = loadHarnessDirectory(dir);
  const validation = validateHarness(harness);
  const groups = HARNESS_COMPONENTS.map((component) => ({
    name: component.name,
    kind: component.kind,
    description: component.description,
    files: harness.files
      .filter((file) => component.pattern.test(file.path))
      .map((file) => file.path)
      .sort(),
  })).filter((group) => group.files.length > 0);
  const known = new Set(groups.flatMap((group) => group.files));
  return {
    dir,
    files: [...harness.files],
    validation,
    groups,
    offSurface: harness.files
      .map((file) => file.path)
      .filter((path) => !known.has(path))
      .sort(),
    loadedAt: new Date().toISOString(),
  };
}

function parseInput(request: HarnessComposeRequest) {
  if (request.input !== undefined) {
    return parseHarnessLearningInput(request.input);
  }
  if (request.inputPath === undefined) {
    throw new Error('choose a probe JSON file, or paste the input');
  }
  const text = readFileSync(request.inputPath, 'utf8');
  if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
    throw new Error('the probe JSON is larger than 2 MB');
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(
      `the probe JSON is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseHarnessLearningInput(value);
}

function outputEntries(dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/**
 * Compose only the edits the caller's probes support. The heavy lifting is the tested benchmark
 * module; this function adds the two things a UI must add: a dry-run preview and a refusal to write
 * over a non-empty output folder without an explicit confirmation.
 */
export function compose(request: HarnessComposeRequest): HarnessComposeResult {
  const baseHarness: Harness = loadHarnessDirectory(request.baseDir);
  const baseValidation = validateHarness(baseHarness);
  if (!baseValidation.ok) {
    throw new Error(`the base harness does not validate: ${baseValidation.problems.join('; ')}`);
  }
  const input = parseInput(request);
  const probes: HarnessProbe[] = [];
  for (const [index, probe] of input.probes.entries()) {
    const candidate = probe.candidate;
    let harness: Harness;
    try {
      harness = applyHarnessEdits(baseHarness, candidate.edits);
    } catch (error) {
      throw new Error(
        `probe ${String(index + 1)} (${candidate.scope}) cannot be applied: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const validation = validateHarness(harness);
    if (!validation.ok) {
      throw new Error(
        `probe ${String(index + 1)} (${candidate.scope}) is not a valid harness: ${validation.problems.join('; ')}`,
      );
    }
    probes.push({
      candidate,
      harness,
      report: probe.report,
      contrast: behaviouralContrast(
        input.reference,
        probe.report,
        harnessDiff(baseHarness, harness).map((change) => change.path),
      ),
    });
  }

  const composed = composeHarness(baseHarness, probes);
  const preview = {
    reference: input.reference,
    probes: probes.map((probe) => ({
      scope: probe.candidate.scope,
      notes: probe.candidate.notes,
      changedPaths: probe.contrast.changedPaths,
      verdict: probe.contrast.verdict,
      evidence: probe.contrast.evidence,
    })),
    decisions: composed.decisions,
    keptBase: composed.keptBase,
  };

  if (request.dryRun === true) {
    return { ...preview, outDir: request.outDir, written: [], conflict: null };
  }

  const existing = outputEntries(request.outDir);
  if (existing.length > 0 && request.overwrite !== true) {
    return { ...preview, outDir: request.outDir, written: [], conflict: { entries: existing } };
  }

  const remaining = new Set(composed.harness.files.map((file) => file.path));
  const deletions = baseHarness.files.filter((file) => !remaining.has(file.path))
    .map((file) => inside(request.outDir, join(request.outDir, file.path)));
  for (const file of composed.harness.files) inside(request.outDir, join(request.outDir, file.path));
  mkdirSync(request.outDir, { recursive: true });
  for (const target of deletions) rmSync(target, { force: true });
  writeHarnessDirectory(request.outDir, composed.harness);
  return {
    ...preview,
    outDir: request.outDir,
    written: composed.harness.files.map((file) => file.path).sort(),
    conflict: null,
  };
}

const STARTER: Readonly<Record<string, string>> = {
  'systemprompt.md': [
    'You are a careful engineering agent working on the repository below.',
    'When a task spans several files, load the `task-shape` skill before planning.',
    'Return whole files, keep the repository\'s existing conventions, and verify before finishing.',
    '',
  ].join('\n'),
  'guardrails.md': [
    'Never delete files outside the project folder.',
    'Reopen every produced output before finishing; a successful write is not evidence of a correct file.',
    'Do not add a dependency the project does not already declare.',
    '',
  ].join('\n'),
  'LongTermMEMORY.md': [
    '# Durable facts',
    '',
    '- The repository\'s own tests are the source of truth.',
    '- Prefer the existing module format and test framework.',
    '',
  ].join('\n'),
  'tool_guidance.md': [
    'Use the repository\'s own commands. Do not invent a tool or a script that is not present.',
    'When a check fails, read its output before changing anything.',
    '',
  ].join('\n'),
  'skills/task-shape/SKILL.md': [
    '---',
    'name: task-shape',
    'description: Plan a change that spans several files',
    '---',
    '',
    '1. Inventory the files the task reaches with scripts/inspect.py.',
    '2. State the files to change and the acceptance criterion before coding.',
    '3. Reopen the changed files and run the checks before finishing.',
    '',
  ].join('\n'),
  'skills/task-shape/scripts/inspect.py': 'print("inspect the task\'s files before planning")\n',
  'sub_agents/explorer/AGENT.md': [
    '---',
    'mode: subagent',
    'description: Return a small, citable summary of a large input',
    '---',
    '',
    'Read only what the task names and return a table of facts with the file and line for each.',
    '',
  ].join('\n'),
  'scripts/verify.py': 'print("reopen every produced output before finishing")\n',
  'plugin/guard.ts': 'export const guard = true;\n',
};

/** Write a small valid harness into an empty folder. Never writes over an existing file. */
export function writeStarter(dir: string): HarnessSnapshot {
  mkdirSync(dir, { recursive: true });
  const entries = readdirSync(dir);
  if (entries.length > 0) {
    throw new Error(`the folder is not empty (${entries.slice(0, 5).join(', ')})`);
  }
  const files = Object.entries(STARTER).map(([path, content]) => ({ path, content }));
  const harness: Harness = { files };
  const validation = validateHarness(harness);
  if (!validation.ok) {
    throw new Error(`the starter harness is invalid: ${validation.problems.join('; ')}`);
  }
  writeHarnessDirectory(dir, harness);
  return snapshotOf(dir);
}
