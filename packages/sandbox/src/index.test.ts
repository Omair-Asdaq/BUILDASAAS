import { describe, expect, it } from 'vitest';
import { DEFAULT_EGRESS_ALLOWLIST, buildDockerRunArgs, isEgressAllowed } from './index.js';
import type { SandboxRunRequest } from './index.js';

const base: SandboxRunRequest = { image: 'alpine:3', command: ['echo', 'hi'] };
const guard = { workspaceRoot: '/tmp' };

function valueAfter(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}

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
  });

  it('honours explicit resource limits', () => {
    const args = buildDockerRunArgs({ ...base, limits: { memoryMb: 2048, cpus: 4, pids: 64 } });
    expect(valueAfter(args, '--memory')).toBe('2048m');
    expect(valueAfter(args, '--cpus')).toBe('4');
    expect(valueAfter(args, '--pids-limit')).toBe('64');
  });

  it('mounts only a validated workspace and never the docker socket', () => {
    const args = buildDockerRunArgs({ ...base, workspace: '/tmp/ws' }, guard);
    const joined = args.join(' ');
    expect(joined).toContain(':/workspace:rw');
    expect(joined).toContain('/workspace');
    expect(joined).not.toContain('docker.sock');
  });

  it('requires a workspace root and rejects unsafe workspace paths', () => {
    expect(() => buildDockerRunArgs({ ...base, workspace: '/tmp/ws' })).toThrow(/workspaceRoot/);
    expect(() => buildDockerRunArgs({ ...base, workspace: '/etc/passwd' }, guard)).toThrow(/escapes the workspace root/);
    expect(() => buildDockerRunArgs({ ...base, workspace: '/tmp/../etc' }, guard)).toThrow(/escapes the workspace root/);
  });

  it('requires an image and a command', () => {
    expect(() => buildDockerRunArgs({ image: '   ', command: ['true'] })).toThrow(/image is required/);
    expect(() => buildDockerRunArgs({ image: 'alpine:3', command: [] })).toThrow(/command is required/);
  });

  it('requires an egress proxy network when an allowlist is given', () => {
    expect(() => buildDockerRunArgs({ ...base, egressAllowlist: ['example.com'] })).toThrow(
      /egress proxy network/,
    );
    const args = buildDockerRunArgs(
      { ...base, egressAllowlist: ['example.com'] },
      { egressNetwork: 'buildasaas-egress' },
    );
    expect(valueAfter(args, '--network')).toBe('buildasaas-egress');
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
});
