import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { readArtifact } from '@buildasaas/runtime';
import type {
  BuildArtifact,
  ContextManifest,
  PlanArtifact,
  ResearchDiscoveryArtifact,
  ResearchReportArtifact,
  StageArtifact,
  VerificationArtifact,
} from '@buildasaas/runtime';

import type { RunArtifacts } from '../shared/ipc.js';
import type { ProjectStore } from './projects.js';
import {
  artifactsFor,
  inside,
  listWorkspaceFiles,
  runRootFor,
  workspaceFor,
  workspaceRelative,
} from './run-paths.js';

const MAX_TEXT_BYTES = 1_000_000;

function readLines(path: string): StageArtifact[] {
  if (!existsSync(path)) {
    return [];
  }
  const text = readFileSync(path, 'utf8');
  const artifacts: StageArtifact[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') {
      continue;
    }
    try {
      const artifact = readArtifact(JSON.parse(line) as unknown);
      if (artifact !== null) {
        artifacts.push(artifact);
      }
    } catch {
      // A torn line is a crash artifact, not a result; the readable lines still describe the run.
    }
  }
  return artifacts;
}

function contextOf(value: unknown): ContextManifest | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Partial<ContextManifest>;
  return typeof record.policy === 'string' &&
    typeof record.stage === 'string' &&
    Array.isArray(record.included) &&
    Array.isArray(record.omitted)
    ? (record as ContextManifest)
    : null;
}

export function loadArtifacts(projects: ProjectStore, projectId: string, runId: string): RunArtifacts {
  const project = projects.get(projectId);
  const runRoot = inside(project.root, runRootFor(project.root, runId));
  const artifactsPath = inside(runRoot, artifactsFor(project.root, runId));
  const workspaceDir = inside(runRoot, workspaceFor(project.root, runId));
  const artifacts = readLines(artifactsPath);
  const plan =
    [...artifacts].reverse().find((entry): entry is PlanArtifact => entry.kind === 'plan') ?? null;
  const builds = artifacts.filter((entry): entry is BuildArtifact => entry.kind === 'build');
  const verification =
    [...artifacts]
      .reverse()
      .find((entry): entry is VerificationArtifact => entry.kind === 'verification') ?? null;
  // A research run writes its own records: what the agent searched for and chose, and what it read.
  const discovery =
    [...artifacts]
      .reverse()
      .find((entry): entry is ResearchDiscoveryArtifact => entry.kind === 'research-discovery') ??
    null;
  const research =
    [...artifacts]
      .reverse()
      .find((entry): entry is ResearchReportArtifact => entry.kind === 'research-report') ?? null;
  const contexts: { stage: string; manifest: ContextManifest }[] = [];
  const planContext = contextOf(plan?.context);
  if (planContext !== null) {
    contexts.push({ stage: 'plan', manifest: planContext });
  }
  for (const build of builds) {
    const buildContext = contextOf(build.context);
    if (buildContext !== null) {
      contexts.push({ stage: `code:attempt-${String(build.attempt)}`, manifest: buildContext });
    }
    const qaContext = contextOf(build.qaContext);
    if (qaContext !== null) {
      contexts.push({ stage: `qa:attempt-${String(build.attempt)}`, manifest: qaContext });
    }
  }
  return {
    runId,
    projectId: project.id,
    runRoot,
    artifactsPath,
    workspaceDir,
    plan,
    builds,
    verification,
    contexts,
    discovery,
    research,
    files: existsSync(workspaceDir) ? listWorkspaceFiles(workspaceDir) : [],
    readAt: new Date().toISOString(),
  };
}

export function readArtifactFile(
  projects: ProjectStore,
  projectId: string,
  runId: string,
  path: string,
): string {
  const project = projects.get(projectId);
  const workspace = inside(project.root, workspaceFor(project.root, runId));
  const target = inside(workspace, join(workspace, workspaceRelative(path)));
  let buffer: Buffer;
  try {
    buffer = readFileSync(target);
  } catch {
    throw new Error(`no file '${path}' in the run workspace`);
  }
  if (buffer.byteLength > MAX_TEXT_BYTES) {
    throw new Error(`'${path}' is larger than 1 MB; open the workspace to inspect it`);
  }
  if (buffer.includes(0)) {
    throw new Error(`'${path}' is binary; open the workspace to inspect it`);
  }
  return buffer.toString('utf8');
}
