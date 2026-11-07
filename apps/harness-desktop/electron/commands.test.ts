import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import type { CliCommandId } from '../shared/ipc.js';
import { buildCommand } from './commands.js';
import { PathGuard } from './paths.js';

const roots: string[] = [];

function repo(): string {
  const root = mkdtempSync(join(tmpdir(), 'harness-studio-commands-'));
  roots.push(root);
  mkdirSync(join(root, 'benchmark', 'dist'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'typescript', 'bin'), { recursive: true });
  mkdirSync(join(root, 'harness'), { recursive: true });
  writeFileSync(join(root, 'benchmark', 'dist', 'cli.js'), 'console.log("fixture")\n');
  writeFileSync(join(root, 'node_modules', 'typescript', 'bin', 'tsc'), 'fixture\n');
  writeFileSync(join(root, 'input.json'), '{}');
  return root;
}

function context(root: string): { repoRoot: string; guard: PathGuard } {
  const guard = new PathGuard();
  guard.allow(root);
  return { repoRoot: root, guard };
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('command allowlist', () => {
  it('builds a path command from structured arguments', () => {
    const root = repo();
    const built = buildCommand(
      { command: 'harness-dir', args: { dir: join(root, 'harness') } },
      context(root),
    );
    expect(built.executable).toBe(process.execPath);
    expect(built.cwd).toBe(root);
    expect(built.args[0]).toBe(join(root, 'benchmark', 'dist', 'cli.js'));
    expect(built.args.slice(1)).toEqual(['harness', '--dir', join(root, 'harness')]);
    expect(built.env.ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('refuses a missing required argument and a path outside the repository', () => {
    const root = repo();
    expect(() =>
      buildCommand({ command: 'harness-dir', args: {} }, context(root)),
    ).toThrow(/missing required argument/);
    expect(() =>
      buildCommand(
        { command: 'harness-dir', args: { dir: join(root, '..', 'outside') } },
        context(root),
      ),
    ).toThrow(/outside/);
  });

  it('keeps the full verify command fixed', () => {
    const root = repo();
    const built = buildCommand({ command: 'verify' }, context(root));
    expect(built.cwd).toBe(root);
    expect(built.args.join(' ')).toContain('pnpm verify');
    expect(built.timeoutMs).toBeGreaterThan(10 * 60 * 1000);
    expect(built.env.NO_COLOR).toBe('1');
  });

  it('builds the benchmark compiler command without a shell', () => {
    const root = repo();
    const built = buildCommand({ command: 'benchmark-build' }, context(root));
    expect(built.args[0]).toBe(join(root, 'node_modules', 'typescript', 'bin', 'tsc'));
    expect(built.args.slice(1)).toEqual(['-p', join(root, 'benchmark', 'tsconfig.json')]);
    expect(built.executable).toBe(process.execPath);
  });

  it('rejects an unknown command', () => {
    const root = repo();
    expect(() =>
      buildCommand({ command: 'rm-rf' as CliCommandId }, context(root)),
    ).toThrow(/unknown command/);
  });
});
