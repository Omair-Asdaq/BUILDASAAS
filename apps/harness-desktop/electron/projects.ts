import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

import type { RunStatus } from '@buildasaas/contracts';

import type { PromotionPreview, PromotionResult, Project, ProjectRun, Criticality } from '../shared/ipc.js';
import { inside, listWorkspaceFiles, runWorkspaceSegment, workspaceFor } from './run-paths.js';

interface Store {
  projects: Project[];
  runs: Record<string, ProjectRun[]>;
}

function emptyStore(): Store {
  return { projects: [], runs: {} };
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'project';
}

function projectId(name: string, root: string): string {
  const digest = createHash('sha256').update(root).digest('hex').slice(0, 8);
  return `p-${slug(name)}-${digest}`;
}

function nonEmptyEntries(root: string): string[] {
  return readdirSync(root).filter((entry) => entry !== '.git' && entry !== '.buildasaas');
}

function runGit(root: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      timeout: 10_000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Local project metadata and the run workspace promotion. This is the app's own bookkeeping; the run
 * itself lives in Postgres and the artifacts live under `<project>/.buildasaas`. Promotion copies the
 * finished workspace into the project root, keeps a backup of replaced files and commits when git is
 * available. Nothing outside a registered project root is written.
 */
export class ProjectStore {
  private store: Store;

  constructor(private readonly file: string) {
    this.store = this.read();
  }

  list(): Project[] {
    return [...this.store.projects].sort((left, right) =>
      left.status === right.status ? left.name.localeCompare(right.name) : left.status === 'active' ? -1 : 1,
    );
  }

  get(projectIdValue: string): Project {
    const project = this.store.projects.find((entry) => entry.id === projectIdValue);
    if (project === undefined) {
      throw new Error(`project '${projectIdValue}' is not registered`);
    }
    return project;
  }

  active(): Project | null {
    return this.store.projects.find((entry) => entry.status === 'active') ?? null;
  }

  create(input: { name: string; root: string; initGit: boolean }): Project {
    const name = input.name.trim();
    if (name === '') {
      throw new Error('a project needs a name');
    }
    const root = input.root;
    if (!existsSync(root)) {
      mkdirSync(root, { recursive: true });
    }
    if (!statSync(root).isDirectory()) {
      throw new Error(`${root} is not a folder`);
    }
    const entries = nonEmptyEntries(root);
    if (entries.length > 0) {
      throw new Error(
        `the project folder must be empty (found ${entries.slice(0, 5).join(', ')}); choose a new folder or remove those files`,
      );
    }
    const duplicate = this.store.projects.find((entry) => entry.root === root);
    if (duplicate !== undefined) {
      return duplicate;
    }
    inside(root, join(root, '.git'));
    inside(root, join(root, '.buildasaas', 'runs'));
    if (input.initGit && !existsSync(join(root, '.git'))) {
      const initialized = runGit(root, ['init']);
      if (initialized === null) {
        throw new Error('git init failed; check that git is installed');
      }
    }
    mkdirSync(join(root, '.buildasaas', 'runs'), { recursive: true });
    const ignoreFile = join(root, '.gitignore');
    const ignore = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8') : '';
    if (!ignore.split(/\r?\n/).includes('.buildasaas/')) {
      writeFileSync(ignoreFile, `${ignore}${ignore === '' || ignore.endsWith('\n') ? '' : '\n'}.buildasaas/\n`, 'utf8');
    }
    const now = new Date().toISOString();
    const project: Project = {
      id: projectId(name, root),
      name,
      root,
      createdAt: now,
      updatedAt: now,
      status: this.active() === null ? 'active' : 'idle',
      gitInitialized: existsSync(join(root, '.git')),
      lastRunId: null,
    };
    this.store.projects.push(project);
    this.write();
    return project;
  }

  setActive(projectIdValue: string): Project {
    const project = this.get(projectIdValue);
    for (const entry of this.store.projects) {
      entry.status = entry.id === project.id ? 'active' : entry.status === 'archived' ? 'archived' : 'idle';
      entry.updatedAt = new Date().toISOString();
    }
    project.updatedAt = new Date().toISOString();
    this.write();
    return project;
  }

  runs(projectIdValue: string): ProjectRun[] {
    return [...(this.store.runs[projectIdValue] ?? [])].sort((left, right) =>
      left.createdAt < right.createdAt ? 1 : -1,
    );
  }

  addRun(run: ProjectRun): void {
    const project = this.get(run.projectId);
    const list = this.store.runs[project.id] ?? [];
    this.store.runs[project.id] = [run, ...list.filter((entry) => entry.runId !== run.runId)];
    project.lastRunId = run.runId;
    project.updatedAt = new Date().toISOString();
    this.write();
  }

  updateRun(
    projectIdValue: string,
    runId: string,
    patch: { status?: RunStatus | null; criticality?: Criticality | null },
  ): void {
    const list = this.store.runs[projectIdValue] ?? [];
    const run = list.find((entry) => entry.runId === runId);
    if (run === undefined) {
      return;
    }
    if (patch.status !== undefined) {
      run.status = patch.status;
    }
    if (patch.criticality !== undefined) {
      run.criticality = patch.criticality;
    }
    this.write();
  }

  /** Rename keeps the identity: the id and root do not change. */
  rename(projectIdValue: string, name: string): Project {
    const next = name.trim();
    if (next === '') {
      throw new Error('a project needs a name');
    }
    const project = this.get(projectIdValue);
    project.name = next;
    project.updatedAt = new Date().toISOString();
    this.write();
    return { ...project };
  }

  /** Archiving is bookkeeping only: it never touches the project folder or its runs. */
  archive(projectIdValue: string): Project {
    const project = this.get(projectIdValue);
    project.status = 'archived';
    project.updatedAt = new Date().toISOString();
    if (this.active() === null) {
      const candidate = this.store.projects.find((entry) => entry.status === 'idle') ?? null;
      if (candidate !== null) {
        candidate.status = 'active';
        candidate.updatedAt = new Date().toISOString();
      }
    }
    this.write();
    return { ...project };
  }

  /** Unregister forgets the project in this app; no file in the project folder is deleted. */
  unregister(projectIdValue: string): void {
    const project = this.get(projectIdValue);
    this.store.projects = this.store.projects.filter((entry) => entry.id !== project.id);
    delete this.store.runs[project.id];
    if (this.active() === null) {
      const candidate = this.store.projects.find((entry) => entry.status !== 'archived') ?? null;
      if (candidate !== null) {
        candidate.status = 'active';
        candidate.updatedAt = new Date().toISOString();
      }
    }
    this.write();
  }

  /** Why this promotion would be refused. `null` means the run may be promoted. */
  promotionBlocked(projectIdValue: string, runId: string): string | null {
    const recorded = (this.store.runs[projectIdValue] ?? []).find((entry) => entry.runId === runId);
    if (recorded === undefined) {
      return 'this run is not recorded for the project; only a recorded succeeded run can be promoted';
    }
    if (recorded.status !== 'succeeded') {
      return `the run is ${recorded.status ?? 'not started'}; only a succeeded run can be promoted`;
    }
    return null;
  }

  /** A dry run: the same enumeration and conflict detection, with nothing written. */
  previewPromotion(projectIdValue: string, runId: string): PromotionPreview {
    const project = this.get(projectIdValue);
    const blocked = this.promotionBlocked(project.id, runId);
    const source = inside(project.root, workspaceFor(project.root, runId));
    if (!existsSync(source)) {
      return {
        projectId: project.id,
        runId,
        files: [],
        conflicts: [],
        unchanged: [],
        blocked: blocked ?? `run '${runId}' has no workspace under ${source}`,
        backupDir: null,
      };
    }
    const files = listWorkspaceFiles(source, Infinity, true);
    const conflicts: string[] = [];
    const unchanged: string[] = [];
    for (const file of files) {
      const target = inside(project.root, join(project.root, file.path));
      if (!existsSync(target)) {
        continue;
      }
      try {
        if (readFileSync(target).equals(readFileSync(join(source, file.path)))) {
          unchanged.push(file.path);
        } else {
          conflicts.push(file.path);
        }
      } catch {
        conflicts.push(file.path);
      }
    }
    return {
      projectId: project.id,
      runId,
      files: files.map((file) => file.path),
      conflicts,
      unchanged,
      blocked,
      backupDir: join(project.root, '.buildasaas', 'promotions', runWorkspaceSegment(runId)),
    };
  }

  promote(projectIdValue: string, runId: string, overwrite = false): PromotionResult {
    const project = this.get(projectIdValue);
    const blocked = this.promotionBlocked(project.id, runId);
    if (blocked !== null) {
      throw new Error(blocked);
    }
    const source = inside(project.root, workspaceFor(project.root, runId));
    if (!existsSync(source)) {
      throw new Error(`run '${runId}' has no workspace under ${source}`);
    }
    const files = listWorkspaceFiles(source, Infinity, true);
    inside(project.root, join(project.root, '.gitignore'));
    inside(project.root, join(project.root, '.git'));
    const backupBase = inside(project.root, join(project.root, '.buildasaas', 'promotions', runWorkspaceSegment(runId), randomUUID(), 'backup'));
    // Validate the entire operation before reading conflicts or writing any files.
    for (const file of files) {
      inside(source, join(source, file.path));
      const target = inside(project.root, join(project.root, file.path));
      if (existsSync(target) && !statSync(target).isFile()) throw new Error(`promotion target is not a file: ${file.path}`);
      inside(backupBase, join(backupBase, file.path));
    }
    const conflicts: string[] = [];
    for (const file of files) {
      const target = inside(project.root, join(project.root, file.path));
      if (existsSync(target)) {
        try {
          if (!readFileSync(target).equals(readFileSync(join(source, file.path)))) {
            conflicts.push(file.path);
          }
        } catch {
          conflicts.push(file.path);
        }
      }
    }
    if (conflicts.length > 0 && !overwrite) {
      return {
        projectId: project.id,
        runId,
        written: [],
        overwritten: [],
        conflicts,
        backupDir: null,
        commit: null,
      };
    }

    const written: string[] = [];
    const overwritten: string[] = [];
    for (const file of files) {
      const from = inside(source, join(source, file.path));
      const to = inside(project.root, join(project.root, file.path));
      mkdirSync(dirname(to), { recursive: true });
      if (existsSync(to)) {
        const backup = inside(project.root, inside(backupBase, join(backupBase, file.path)));
        mkdirSync(dirname(backup), { recursive: true });
        copyFileSync(to, backup);
        overwritten.push(file.path);
      }
      copyFileSync(from, to);
      written.push(file.path);
    }

    let commit: string | null = null;
    if (existsSync(join(project.root, '.git'))) {
      const ignoreFile = inside(project.root, join(project.root, '.gitignore'));
      const ignore = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf8') : '';
      if (!ignore.split(/\r?\n/).includes('.buildasaas/')) {
        writeFileSync(
          ignoreFile,
          `${ignore}${ignore === '' || ignore.endsWith('\n') ? '' : '\n'}.buildasaas/\n`,
          'utf8',
        );
      }
      runGit(project.root, ['add', '-A']);
      const status = runGit(project.root, ['status', '--porcelain']);
      if (status !== null && status !== '') {
        runGit(project.root, [
          '-c',
          'user.name=BUILDASAAS',
          '-c',
          'user.email=buildasaas@local',
          'commit',
          '-m',
          `BUILDASAAS run ${runId}`,
        ]);
        commit = runGit(project.root, ['rev-parse', '--short', 'HEAD']);
      }
    }

    const list = this.store.runs[project.id] ?? [];
    const run = list.find((entry) => entry.runId === runId);
    if (run !== undefined) {
      run.promotedAt = new Date().toISOString();
    }
    project.updatedAt = new Date().toISOString();
    this.write();
    return {
      projectId: project.id,
      runId,
      written,
      overwritten,
      conflicts: [],
      backupDir: overwritten.length > 0 ? backupBase : null,
      commit,
    };
  }

  private read(): Store {
    if (!existsSync(this.file)) {
      return emptyStore();
    }
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<Store>;
      return {
        projects: Array.isArray(parsed.projects) ? parsed.projects : [],
        runs: typeof parsed.runs === 'object' && parsed.runs !== null ? parsed.runs : {},
      };
    } catch {
      return emptyStore();
    }
  }

  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.tmp`;
    const content = `${JSON.stringify(this.store, null, 2)}\n`;
    try {
      writeFileSync(temporary, content, 'utf8');
      renameSync(temporary, this.file);
    } catch {
      writeFileSync(this.file, content, 'utf8');
      rmSync(temporary, { force: true });
    }
  }
}
