import { existsSync, mkdirSync, mkdtempSync, rmSync, rmdirSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_EGRESS_ALLOWLIST, DockerSandboxRunner, buildDockerRunArgs, isEgressAllowed } from './index.js';
import type { SandboxRunRequest } from './index.js';

const base: SandboxRunRequest = { image: 'alpine:3', command: ['echo', 'hi'] };
const guard = { workspaceRoot: '/tmp' };

function valueAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

/**
 * Symlink creation needs privileges (Windows without developer mode throws). Probe once so the
 * symlink-rejection test is reported as skipped where it cannot run, rather than silently passing.
 */
const symlinksSupported = ((): boolean => {
  const probe = mkdtempSync(join(tmpdir(), 'buildasaas-symprobe-'));
  try {
    symlinkSync(probe, join(probe, 'link'), 'dir');
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

describe('docker run args', () => {
  it('blocks egress by default', () => {
    const args = buildDockerRunArgs(base);
    expect(valueAfter(args, '--network')).toBe('none');
  });

  it('hardens the container', () => {
    const args = buildDockerRunArgs(base);
    expect(valueAfter(args, '--cap-drop')).toBe('ALL');
    expect(valueAfter(args, '--security-opt')).toBe('no-new-privileges');
    expect(args).toContain('--read-only');
    expect(valueAfter(args, '--memory')).toBe('512m');
    expect(valueAfter(args, '--cpus')).toBe('1');
    expect(valueAfter(args, '--pids-limit')).toBe('256');
    // Runs as an unprivileged account by default, not root.
    expect(valueAfter(args, '--user')).toBe('65534:65534');
  });

  it('honours an explicit container user', () => {
    const args = buildDockerRunArgs(base, { user: '1000:1000' });
    expect(valueAfter(args, '--user')).toBe('1000:1000');
  });

  it('honours explicit resource limits', () => {
    const args = buildDockerRunArgs({ ...base, limits: { memoryMb: 2048, cpus: 4, pids: 64 } });
    expect(valueAfter(args, '--memory')).toBe('2048m');
    expect(valueAfter(args, '--cpus')).toBe('4');
    expect(valueAfter(args, '--pids-limit')).toBe('64');
  });

  it('mounts only a validated workspace and never the docker socket', () => {
    const args = buildDockerRunArgs({ ...base, workspace: '/tmp/ws' }, guard);
    // The exact mount string, not just a substring: a wrong source or a missing `:rw` must fail.
    expect(valueAfter(args, '-v')).toBe(`${resolve('/tmp/ws')}:/workspace:rw`);
    expect(args).not.toContain('docker.sock');
  });

  it('refuses a linked workspace ancestor even when it points inside the guard root', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-mountlink-'));
    const other = join(root, 'other');
    const workspace = join(other, 'workspace');
    const link = join(root, 'linked-run');
    try {
      mkdirSync(workspace, { recursive: true });
      symlinkSync(other, link, 'junction');
      expect(() => buildDockerRunArgs({ ...base, workspace: join(link, 'workspace') }, { workspaceRoot: root }))
        .toThrow(/symlink/);
    } finally {
      if (existsSync(link)) rmSync(link);
      if (existsSync(workspace)) rmdirSync(workspace);
      if (existsSync(other)) rmdirSync(other);
      rmdirSync(root);
    }
  });

  (symlinksSupported ? it : it.skip)('rejects a symlinked workspace', () => {
    const root = mkdtempSync(join(tmpdir(), 'buildasaas-symroot-'));
    try {
      const workspace = join(root, 'ws');
      mkdirSync(workspace, { recursive: true });
      const link = join(root, 'link');
      symlinkSync(workspace, link, 'dir');
      expect(() => buildDockerRunArgs({ ...base, workspace: link }, { workspaceRoot: root })).toThrow(
        /symlink/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('requires a workspace root and rejects unsafe workspace paths', () => {
    expect(() => buildDockerRunArgs({ ...base, workspace: '/tmp/ws' })).toThrow(/workspaceRoot/);
    expect(() => buildDockerRunArgs({ ...base, workspace: '/tmp/ws' }, { workspaceRoot: '   ' })).toThrow(
      /workspaceRoot/,
    );
    expect(() => buildDockerRunArgs({ ...base, workspace: '/etc/passwd' }, guard)).toThrow(/escapes the workspace root/);
    expect(() => buildDockerRunArgs({ ...base, workspace: '/tmp/../etc' }, guard)).toThrow(/escapes the workspace root/);
  });

  it('requires an image and a command', () => {
    expect(() => buildDockerRunArgs({ image: '   ', command: ['true'] })).toThrow(/image is required/);
    expect(() => buildDockerRunArgs({ image: 'alpine:3', command: [] })).toThrow(/command is required/);
  });

  it('rejects an image that begins with a dash, so it cannot be read as a flag', () => {
    expect(() => buildDockerRunArgs({ image: '--privileged', command: ['true'] })).toThrow(/must not begin with/);
  });

  it('requires an egress proxy network when an allowlist is given', () => {
    expect(() => buildDockerRunArgs({ ...base, egressAllowlist: ['example.com'] })).toThrow(
      /egress proxy network/,
    );
    const args = buildDockerRunArgs(
      { ...base, egressAllowlist: ['example.com'] },
      { egressNetwork: 'buildasaas-egress', egressHosts: ['example.com'] },
    );
    expect(valueAfter(args, '--network')).toBe('buildasaas-egress');
  });

  it('refuses an allowlist the proxy does not grant, and one with no granted hosts configured', () => {
    expect(() =>
      buildDockerRunArgs({ ...base, egressAllowlist: ['example.com'] }, { egressNetwork: 'buildasaas-egress' }),
    ).toThrow(/egressHosts/);
    expect(() =>
      buildDockerRunArgs(
        { ...base, egressAllowlist: ['registry.npmjs.org', 'evil.example'] },
        { egressNetwork: 'buildasaas-egress', egressHosts: ['registry.npmjs.org'] },
      ),
    ).toThrow(/does not grant: evil\.example/);
  });

  it('points a granted request at the proxy, and never a request without egress', () => {
    const config = {
      egressNetwork: 'buildasaas-egress',
      egressHosts: ['registry.npmjs.org'],
      egressProxyUrl: 'http://egress-proxy:3128',
    };
    const granted = buildDockerRunArgs({ ...base, egressAllowlist: ['registry.npmjs.org'] }, config);
    expect(granted).toContain('HTTPS_PROXY=http://egress-proxy:3128');
    expect(granted).toContain('npm_config_https_proxy=http://egress-proxy:3128');

    const offline = buildDockerRunArgs(base, config);
    expect(valueAfter(offline, '--network')).toBe('none');
    expect(offline.some((arg) => arg.startsWith('HTTPS_PROXY='))).toBe(false);
  });

  it('sizes /tmp from the limits and refuses a nonsense size', () => {
    expect(valueAfter(buildDockerRunArgs(base), '--tmpfs')).toBe('/tmp:rw,noexec,nosuid,size=64m');
    expect(valueAfter(buildDockerRunArgs({ ...base, limits: { tmpMb: 256 } }), '--tmpfs')).toBe(
      '/tmp:rw,noexec,nosuid,size=256m',
    );
    expect(() => buildDockerRunArgs({ ...base, limits: { tmpMb: 0 } })).toThrow(/tmpMb/);
  });

  it('passes env and command through', () => {
    const args = buildDockerRunArgs({
      image: 'alpine:3',
      command: ['sh', '-c', 'echo $FOO'],
      env: { FOO: 'bar' },
    });
    expect(valueAfter(args, '--env')).toBe('FOO=bar');
    expect(args.slice(-4)).toEqual(['alpine:3', 'sh', '-c', 'echo $FOO']);
  });
});

describe('egress helpers', () => {
  it('defaults to denying all hosts', () => {
    expect(DEFAULT_EGRESS_ALLOWLIST).toHaveLength(0);
    expect(isEgressAllowed('example.com', DEFAULT_EGRESS_ALLOWLIST)).toBe(false);
    expect(isEgressAllowed('registry.npmjs.org', ['registry.npmjs.org'])).toBe(true);
  });

  it('compares hosts case-insensitively and ignores a port', () => {
    expect(isEgressAllowed('EXAMPLE.com', ['example.com'])).toBe(true);
    expect(isEgressAllowed('example.com', ['  Example.COM  '])).toBe(true);
    expect(isEgressAllowed('example.com:443', ['example.com'])).toBe(true);
    expect(isEgressAllowed('evil.example.com', ['example.com'])).toBe(false);
  });
});

describe('sandbox runner input validation', () => {
  it('rejects a non-positive or non-finite timeout before spawning anything', async () => {
    const runner = new DockerSandboxRunner();
    await expect(runner.run({ image: 'alpine:3', command: ['true'], timeoutMs: 0 })).rejects.toThrow(
      /timeoutMs/,
    );
    await expect(
      runner.run({ image: 'alpine:3', command: ['true'], timeoutMs: Number.NaN }),
    ).rejects.toThrow(/timeoutMs/);
  });
});
