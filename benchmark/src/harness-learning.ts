import { applyHarnessEdits, harnessDiff, normalizeHarnessPath, validateHarness } from './harness.js';
import type { Harness, HarnessEdit } from './harness.js';
import {
  addLibraryEntry,
  libraryEntryId,
} from './harness-library.js';
import type {
  ExperienceEntry,
  HarnessLibrary,
  HarnessLibraryEntry,
} from './harness-library.js';

/**
 * Task-level recursion without an answer key, as Harness2 defines it:
 *
 *   Propose — run the current harness once (the reference), then write two candidate changes: an
 *             invariant one about how the agent works, and a domain one about what a practitioner knows.
 *   Probe   — run each candidate on the same task under the same conditions and compare behaviour with
 *             the reference. The contrast says whether the change addressed the weakness it targeted,
 *             changed nothing, or made something worse.
 *   Compose — keep and merge only the changes a contrast supports; otherwise keep the base. KEEP_BASE
 *             is a real answer, not a failure.
 *
 * What this module deliberately does not do: judge correctness. With an answer key, the benchmark's
 * hidden suite does that. Without one, a behavioural contrast is the only honest signal, and a single
 * rollout is weak evidence — a multi-component change is called `confounded`, never `helped`.
 */
export type HarnessTaskSplit = 'dev' | 'test' | 'heldout';

export interface HarnessTask {
  id: string;
  set: string;
  description: string;
  split: HarnessTaskSplit;
}

export type ExecutionOutcome = 'succeeded' | 'failed' | 'unresolved';

/** What a run did, in the terms a contrast can compare. No score: the harness editor never sees one. */
export interface ExecutionReport {
  taskId: string;
  outcome: ExecutionOutcome;
  stages: readonly string[];
  toolCalls: number;
  toolErrors: number;
  /** The run's own failure signature, or `null` when it produced a result. */
  failure: string | null;
  costUsd: number | null;
  artifactDigest: string | null;
}

export interface HarnessCandidate {
  scope: 'invariant' | 'domain';
  edits: readonly HarnessEdit[];
  notes: string;
}

export type ContrastVerdict = 'helped' | 'hurt' | 'no observed effect' | 'confounded';

export interface BehaviouralContrast {
  changedPaths: readonly string[];
  verdict: ContrastVerdict;
  evidence: readonly string[];
}

export interface HarnessProbe {
  candidate: HarnessCandidate;
  harness: Harness;
  report: ExecutionReport;
  contrast: BehaviouralContrast;
}

export interface RejectedCandidate {
  scope: HarnessCandidate['scope'];
  notes: string;
  reason: string;
}

export interface ComposeDecision {
  path: string;
  action: 'kept' | 'revised' | 'dropped';
  evidence: string;
}

export interface ComposeResult {
  harness: Harness;
  decisions: readonly ComposeDecision[];
  keptBase: boolean;
}

export interface HarnessLearningPorts {
  /** The editor: two candidates from the task, the current harness, the reference and the library. */
  propose(input: {
    task: HarnessTask;
    harness: Harness;
    reference: ExecutionReport;
    library: readonly HarnessLibraryEntry[];
  }): Promise<readonly HarnessCandidate[]>;
  /** Run one harness on the same task. The port decides how; this module never executes a file itself. */
  execute(input: { task: HarnessTask; harness: Harness; label: string }): Promise<ExecutionReport>;
  /** The reflector. Only called when an edit was adopted; an unsupported lesson must be `null`. */
  reflect?(input: {
    task: HarnessTask;
    reference: ExecutionReport;
    composed: Harness;
    decisions: readonly ComposeDecision[];
    probes: readonly HarnessProbe[];
    final: ExecutionReport;
  }): Promise<ExperienceEntry | null>;
}

/** The hand-written input a compose run reads: a reference run and the probes already executed. */
export interface HarnessLearningInput {
  reference: ExecutionReport;
  probes: readonly { candidate: HarnessCandidate; report: ExecutionReport }[];
}

function asObject(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${what} is not a JSON object`);
  }
  return value as Record<string, unknown>;
}

function stringField(value: unknown, what: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${what} must be a string`);
  }
  return value;
}

function countField(value: unknown, what: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new Error(`${what} must be an integer >= 0`);
  }
  return value;
}

function outcomeField(value: unknown, what: string): ExecutionOutcome {
  if (value !== 'succeeded' && value !== 'failed' && value !== 'unresolved') {
    throw new Error(`${what} must be "succeeded", "failed" or "unresolved"`);
  }
  return value;
}

/** A strict reader for one execution report: an unknown field is ignored, a wrong one is refused. */
export function parseExecutionReport(value: unknown, what = 'execution report'): ExecutionReport {
  const record = asObject(value, what);
  if (!Array.isArray(record.stages) || !record.stages.every((stage) => typeof stage === 'string')) {
    throw new Error(`${what}.stages must be an array of strings`);
  }
  const failure = record.failure;
  if (failure !== null && typeof failure !== 'string') {
    throw new Error(`${what}.failure must be a string or null`);
  }
  const cost = record.costUsd;
  if (cost !== null && (typeof cost !== 'number' || !Number.isFinite(cost) || cost < 0)) {
    throw new Error(`${what}.costUsd must be a non-negative number or null`);
  }
  const digest = record.artifactDigest;
  if (digest !== null && typeof digest !== 'string') {
    throw new Error(`${what}.artifactDigest must be a string or null`);
  }
  return {
    taskId: stringField(record.taskId, `${what}.taskId`),
    outcome: outcomeField(record.outcome, `${what}.outcome`),
    stages: record.stages,
    toolCalls: countField(record.toolCalls, `${what}.toolCalls`),
    toolErrors: countField(record.toolErrors, `${what}.toolErrors`),
    failure,
    costUsd: cost,
    artifactDigest: digest,
  };
}

function parseCandidate(value: unknown, what: string): HarnessCandidate {
  const record = asObject(value, what);
  const scope = record.scope;
  if (scope !== 'invariant' && scope !== 'domain') {
    throw new Error(`${what}.scope must be "invariant" or "domain"`);
  }
  if (!Array.isArray(record.edits)) {
    throw new Error(`${what}.edits must be an array`);
  }
  const edits: HarnessEdit[] = record.edits.map((edit, index) => {
    const entry = asObject(edit, `${what}.edits[${String(index)}]`);
    const op = entry.op;
    if (op !== 'write' && op !== 'delete') {
      throw new Error(`${what}.edits[${String(index)}].op must be "write" or "delete"`);
    }
    const path = stringField(entry.path, `${what}.edits[${String(index)}].path`);
    if (op === 'delete') {
      if (entry.content !== undefined) {
        throw new Error(`${what}.edits[${String(index)}] is a delete, so it must carry no content`);
      }
      return { op: 'delete', path };
    }
    return { op: 'write', path, content: stringField(entry.content, `${what}.edits[${String(index)}].content`) };
  });
  return {
    scope,
    edits,
    notes: stringField(record.notes, `${what}.notes`),
  };
}

/**
 * Read the offline compose input. Every probe must report on the reference's task: a contrast between
 * runs of different tasks is not a behavioural contrast, and treating it as one would let a compose
 * decision rest on the wrong evidence.
 */
export function parseHarnessLearningInput(value: unknown): HarnessLearningInput {
  const record = asObject(value, 'harness input');
  const reference = parseExecutionReport(record.reference, 'harness input.reference');
  if (!Array.isArray(record.probes)) {
    throw new Error('harness input.probes must be an array');
  }
  const probes = record.probes.map((probe, index) => {
    const what = `harness input.probes[${String(index)}]`;
    const entry = asObject(probe, what);
    const candidate = parseCandidate(entry.candidate, `${what}.candidate`);
    const report = parseExecutionReport(entry.report, `${what}.report`);
    if (report.taskId !== reference.taskId) {
      throw new Error(
        `${what}.report is for ${report.taskId}, not the reference task ${reference.taskId}`,
      );
    }
    return { candidate, report };
  });
  return { reference, probes };
}

export interface HarnessLearningResult {
  base: Harness;
  harness: Harness;
  keptBase: boolean;
  reference: ExecutionReport;
  final: ExecutionReport;
  rejected: readonly RejectedCandidate[];
  probes: readonly HarnessProbe[];
  decisions: readonly ComposeDecision[];
  entry: HarnessLibraryEntry | null;
  library: HarnessLibrary;
}

function describe(report: ExecutionReport): string {
  const failure = report.failure === null ? '' : `, failure "${report.failure}"`;
  const cost = report.costUsd === null ? '' : `, $${report.costUsd.toFixed(4)}`;
  return `${report.outcome} after ${String(report.toolCalls)} tool call(s), ${String(report.toolErrors)} error(s)${cost}${failure}`;
}

/**
 * Compare one candidate's run with the reference run. One changed component can be attributed; two or
 * more cannot, and a single rollout that flips the outcome is the only thing strong enough to say
 * `helped`. Cost and call-count improvements alone are `no observed effect`, never a reason to adopt.
 */
export function behaviouralContrast(
  reference: ExecutionReport,
  candidate: ExecutionReport,
  changedPaths: readonly string[],
): BehaviouralContrast {
  const evidence = [`reference: ${describe(reference)}`, `candidate: ${describe(candidate)}`];
  if (changedPaths.length === 0) {
    return {
      changedPaths,
      verdict: 'no observed effect',
      evidence: [...evidence, 'the candidate harness is identical to the reference'],
    };
  }
  if (changedPaths.length > 1) {
    return {
      changedPaths,
      verdict: 'confounded',
      evidence: [
        ...evidence,
        `the candidate changed ${String(changedPaths.length)} components at once (${changedPaths.join(', ')}), so no execution isolates one of them`,
      ],
    };
  }
  if (candidate.outcome === 'succeeded' && reference.outcome !== 'succeeded') {
    return { changedPaths, verdict: 'helped', evidence: [...evidence, 'the candidate succeeded where the reference did not'] };
  }
  if (candidate.outcome !== 'succeeded' && reference.outcome === 'succeeded') {
    return { changedPaths, verdict: 'hurt', evidence: [...evidence, 'the candidate failed where the reference succeeded'] };
  }
  if (candidate.toolErrors > reference.toolErrors) {
    return {
      changedPaths,
      verdict: 'hurt',
      evidence: [
        ...evidence,
        `tool errors rose from ${String(reference.toolErrors)} to ${String(candidate.toolErrors)}`,
      ],
    };
  }
  return {
    changedPaths,
    verdict: 'no observed effect',
    evidence: [...evidence, 'the outcome did not change, and no other change is strong enough to adopt'],
  };
}

function editFor(candidate: HarnessCandidate, path: string): HarnessEdit | undefined {
  return candidate.edits.find((edit) => normalizeHarnessPath(edit.path) === path);
}

/**
 * Keep only the components a probe supports. A component is dropped when any probe that changed it
 * reports `hurt`, when no probe reports `helped`, or when two probes propose different edits for it.
 * `confounded` never supports a component, because it cannot attribute the change.
 *
 * If the composed harness does not validate — for example a skill was kept without the script it
 * names — composition keeps the base rather than shipping a broken tree.
 */
export function composeHarness(base: Harness, probes: readonly HarnessProbe[]): ComposeResult {
  const decisions: ComposeDecision[] = [];
  const kept = new Map<string, HarnessEdit>();

  const paths = [...new Set(probes.flatMap((probe) => probe.contrast.changedPaths))].sort();
  for (const path of paths) {
    const forPath = probes.filter((probe) => probe.contrast.changedPaths.includes(path));
    const hurt = forPath.find((probe) => probe.contrast.verdict === 'hurt');
    if (hurt !== undefined) {
      decisions.push({
        path,
        action: 'dropped',
        evidence: `a probe changed ${path} and ${hurt.contrast.evidence.join('; ')}`,
      });
      continue;
    }
    const helped = forPath.filter((probe) => probe.contrast.verdict === 'helped');
    if (helped.length === 0) {
      decisions.push({
        path,
        action: 'dropped',
        evidence: `no probe attributed an improvement to ${path}: ${forPath
          .map((probe) => probe.contrast.verdict)
          .join(', ')}`,
      });
      continue;
    }
    const edits = helped.map((probe) => editFor(probe.candidate, path));
    if (edits.some((edit) => edit === undefined)) {
      decisions.push({
        path,
        action: 'dropped',
        evidence: `a probe reported ${path} changed but its candidate has no edit for it`,
      });
      continue;
    }
    const first = edits[0];
    if (first === undefined) {
      continue;
    }
    const conflicting = edits.some(
      (edit) => edit?.op !== first.op || (edit?.content ?? '') !== (first.content ?? ''),
    );
    if (conflicting) {
      decisions.push({
        path,
        action: 'dropped',
        evidence: `${String(helped.length)} probes proposed different edits for ${path}`,
      });
      continue;
    }
    kept.set(path, first);
    decisions.push({
      path,
      action: 'kept',
      evidence: `${String(helped.length)} probe(s) attributed the improvement to ${path}: ${helped
        .map((probe) => probe.contrast.evidence.join('; '))
        .join(' | ')}`,
    });
  }

  if (kept.size === 0) {
    return { harness: base, decisions, keptBase: true };
  }
  let harness: Harness;
  try {
    harness = applyHarnessEdits(base, [...kept.values()]);
  } catch (error) {
    decisions.push({
      path: [...kept.keys()].join(', '),
      action: 'dropped',
      evidence: `the kept edits could not be applied: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { harness: base, decisions, keptBase: true };
  }
  const validation = validateHarness(harness);
  if (!validation.ok) {
    decisions.push({
      path: [...kept.keys()].join(', '),
      action: 'dropped',
      evidence: `the composed harness does not validate: ${validation.problems.join('; ')}`,
    });
    return { harness: base, decisions, keptBase: true };
  }
  return { harness, decisions, keptBase: false };
}

/**
 * One Propose–Probe–Compose round. Dev only: a test or held-out task is refused before anything runs,
 * for the same reason the training pipeline refuses its traces — an edit validated on the task it is
 * judged by has graded itself.
 */
export async function runHarnessLearning(input: {
  task: HarnessTask;
  base: Harness;
  reference: ExecutionReport;
  library: HarnessLibrary;
  ports: HarnessLearningPorts;
  now: () => string;
}): Promise<HarnessLearningResult> {
  if (input.task.split !== 'dev') {
    throw new Error(
      `harness learning is dev-only: ${input.task.id} is ${input.task.split}, and an edit is never judged on the task it was selected by`,
    );
  }
  if (input.reference.taskId !== input.task.id) {
    throw new Error(
      `the reference report is for ${input.reference.taskId}, not the task under refinement (${input.task.id})`,
    );
  }
  const baseValidation = validateHarness(input.base);
  if (!baseValidation.ok) {
    throw new Error(`the base harness does not validate: ${baseValidation.problems.join('; ')}`);
  }

  const proposed = await input.ports.propose({
    task: input.task,
    harness: input.base,
    reference: input.reference,
    library: input.library.entries.filter((entry) => entry.taskSet === input.task.set),
  });

  const rejected: RejectedCandidate[] = [];
  const probes: HarnessProbe[] = [];
  for (const candidate of proposed) {
    if (candidate.edits.length === 0) {
      rejected.push({ scope: candidate.scope, notes: candidate.notes, reason: 'the candidate has no edit' });
      continue;
    }
    let harness: Harness;
    try {
      harness = applyHarnessEdits(input.base, candidate.edits);
    } catch (error) {
      rejected.push({
        scope: candidate.scope,
        notes: candidate.notes,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    const validation = validateHarness(harness);
    if (!validation.ok) {
      rejected.push({
        scope: candidate.scope,
        notes: candidate.notes,
        reason: `the candidate harness does not validate: ${validation.problems.join('; ')}`,
      });
      continue;
    }
    let report: ExecutionReport;
    try {
      report = await input.ports.execute({ task: input.task, harness, label: `${candidate.scope}:${candidate.notes}` });
    } catch (error) {
      rejected.push({
        scope: candidate.scope,
        notes: candidate.notes,
        reason: `the probe did not run: ${error instanceof Error ? error.message : String(error)}`,
      });
      continue;
    }
    if (report.taskId !== input.task.id) {
      rejected.push({
        scope: candidate.scope,
        notes: candidate.notes,
        reason: `the probe reported on ${report.taskId}, not ${input.task.id}`,
      });
      continue;
    }
    const changedPaths = harnessDiff(input.base, harness).map((change) => change.path);
    probes.push({
      candidate,
      harness,
      report,
      contrast: behaviouralContrast(input.reference, report, changedPaths),
    });
  }

  const composed = composeHarness(input.base, probes);
  let harness = composed.harness;
  let keptBase = composed.keptBase;
  let decisions = [...composed.decisions];
  let final = input.reference;
  if (!keptBase) {
    try {
      final = await input.ports.execute({ task: input.task, harness, label: 'composed' });
      if (final.taskId !== input.task.id) {
        decisions = [
          ...decisions,
          {
            path: '(composed)',
            action: 'dropped',
            evidence: `the composed run reported on ${final.taskId}, not ${input.task.id}; kept the base`,
          },
        ];
        harness = input.base;
        keptBase = true;
        final = input.reference;
      }
    } catch (error) {
      decisions = [
        ...decisions,
        {
          path: '(composed)',
          action: 'dropped',
          evidence: `the composed harness did not run: ${error instanceof Error ? error.message : String(error)}; kept the base`,
        },
      ];
      harness = input.base;
      keptBase = true;
      final = input.reference;
    }
  }

  let library = input.library;
  let entry: HarnessLibraryEntry | null = null;
  if (!keptBase && input.ports.reflect !== undefined) {
    const experience = await input.ports.reflect({
      task: input.task,
      reference: input.reference,
      composed: harness,
      decisions,
      probes,
      final,
    });
    if (experience !== null) {
      const id = libraryEntryId(input.task.id, harness);
      const existing = library.entries.find((candidate) => candidate.id === id);
      if (existing !== undefined) {
        entry = existing;
      } else {
        entry = {
          id,
          taskId: input.task.id,
          taskSet: input.task.set,
          harness: harness.files,
          experience,
          adoptedAt: input.now(),
        };
        library = addLibraryEntry(library, entry);
      }
    }
  }

  return {
    base: input.base,
    harness,
    keptBase,
    reference: input.reference,
    final,
    rejected,
    probes,
    decisions,
    entry,
    library,
  };
}
