import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadArtifacts, readArtifactFile } from './artifacts.js';
import { ProjectStore } from './projects.js';
import { runRootFor, workspaceFor } from './run-paths.js';

const roots: string[] = [];
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'promotion-safety-'));
  roots.push(root);
  return root;
};
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = temp();
  const store = new ProjectStore(join(temp(), 'projects.json'));
  const project = store.create({ name: 'Project', root, initGit: false });
  const workspace = workspaceFor(root, 'run');
  mkdirSync(workspace, { recursive: true });
  store.addRun({
    runId: 'run',
    projectId: project.id,
    mode: 'task',
    spec: 'fixture',
    createdAt: new Date().toISOString(),
    status: 'succeeded',
    criticality: null,
    promotedAt: null,
  });
  return { root, store, project, workspace };
}

describe('promotion and artifact containment', () => {
  it('refuses an escaped bookkeeping directory when registering a project', () => {
    const root = temp();
    const outside = temp();
    symlinkSync(outside, join(root, '.buildasaas'), 'junction');
    const store = new ProjectStore(join(temp(), 'projects.json'));
    expect(() => store.create({ name: 'Unsafe', root, initGit: false })).toThrow(/outside/);
    expect(existsSync(join(outside, 'runs'))).toBe(false);
  });
  it('rejects a project junction before writing any file, including a missing nested destination', () => {
    const { root, store, project, workspace } = fixture();
    const outside = temp();
    writeFileSync(join(outside, 'keep.txt'), 'original');
    symlinkSync(outside, join(root, 'z-link'), 'junction');
    mkdirSync(join(workspace, 'z-link', 'new', 'nested'), { recursive: true });
    writeFileSync(join(workspace, 'a-first.txt'), 'must not write');
    writeFileSync(join(workspace, 'z-link', 'new', 'nested', 'file.txt'), 'unsafe');
    expect(() => store.promote(project.id, 'run', true)).toThrow(/outside/);
    expect(existsSync(join(root, 'a-first.txt'))).toBe(false);
    expect(existsSync(join(outside, 'new'))).toBe(false);
    expect(readFileSync(join(outside, 'keep.txt'), 'utf8')).toBe('original');
  });

  it('rejects workspace and artifact junctions when reading or promoting', () => {
    const { root, store, project, workspace } = fixture();
    const outside = temp();
    writeFileSync(join(outside, 'secret.txt'), 'private');
    symlinkSync(outside, join(workspace, 'linked'), 'junction');
    expect(() => readArtifactFile(store, project.id, 'run', 'linked/secret.txt')).toThrow(
      /outside/,
    );
    expect(() => store.promote(project.id, 'run', true)).toThrow(/outside/);
    rmSync(runRootFor(root, 'run'), { recursive: true, force: true });
    symlinkSync(outside, runRootFor(root, 'run'), 'junction');
    expect(() => loadArtifacts(store, project.id, 'run')).toThrow(/outside/);
  });

  it('refuses a backup junction before writing into the project', () => {
    const { root, store, project, workspace } = fixture();
    symlinkSync(temp(), join(root, '.buildasaas', 'promotions'), 'junction');
    writeFileSync(join(workspace, 'output.txt'), 'new');
    expect(() => store.promote(project.id, 'run', true)).toThrow(/outside/);
    expect(existsSync(join(root, 'output.txt'))).toBe(false);
  });

  it('promotes more than the UI file limit without truncation', () => {
    const { root, store, project, workspace } = fixture();
    for (let index = 0; index < 4_001; index += 1)
      writeFileSync(join(workspace, `file-${String(index)}.txt`), 'generated');
    const result = store.promote(project.id, 'run', true);
    expect(result.written).toHaveLength(4_001);
    expect(result.conflicts).toEqual([]);
    expect(readFileSync(join(root, 'file-4000.txt'), 'utf8')).toBe('generated');
  }, 60_000);

  it('retains separate original backups for repeated overwrite attempts', () => {
    const { root, store, project, workspace } = fixture();
    writeFileSync(join(root, 'file-0.txt'), 'original');
    writeFileSync(join(workspace, 'file-0.txt'), 'generated');
    const result = store.promote(project.id, 'run', true);
    writeFileSync(join(workspace, 'file-0.txt'), 'second');
    const second = store.promote(project.id, 'run', true);
    expect(second.backupDir).not.toBe(result.backupDir);
    expect(readFileSync(join(result.backupDir ?? '', 'file-0.txt'), 'utf8')).toBe('original');
    expect(readFileSync(join(second.backupDir ?? '', 'file-0.txt'), 'utf8')).toBe('generated');
  });
});
