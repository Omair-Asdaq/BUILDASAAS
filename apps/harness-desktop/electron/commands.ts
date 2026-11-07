import { existsSync } from 'node:fs';
import { join } from 'node:path';

import type { CliCommandId, CliRunRequest } from '../shared/ipc.js';
import type { PathGuard } from './paths.js';

export interface BuiltCommand {
  id: CliCommandId;
  label: string;
  executable: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export interface CommandContext {
  repoRoot: string;
  guard: PathGuard;
}

const CLI_TIMEOUT_MS = 10 * 60 * 1000;
const VERIFY_TIMEOUT_MS = 30 * 60 * 1000;

function required(args: Readonly<Record<string, string>> | undefined, name: string): string {
  const value = args?.[name]?.trim();
  if (value === undefined || value === '') {
    throw new Error(`missing required argument: ${name}`);
  }
  return value;
}

function optional(args: Readonly<Record<string, string>> | undefined, name: string): string | undefined {
  const value = args?.[name]?.trim();
  return value === '' ? undefined : value;
}

/** `node` here means the Electron binary running as Node, so the app does not depend on a PATH node. */
function cliCommand(
  context: CommandContext,
  id: CliCommandId,
  label: string,
  cliArgs: readonly string[],
  timeoutMs = CLI_TIMEOUT_MS,
): BuiltCommand {
  const cli = join(context.repoRoot, 'benchmark', 'dist', 'cli.js');
  if (!existsSync(cli)) {
    throw new Error(
      'benchmark/dist/cli.js is missing — build the benchmark first (Dashboard → Build benchmark).',
    );
  }
  return {
    id,
    label,
    executable: process.execPath,
    args: [cli, ...cliArgs],
    cwd: context.repoRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1', FORCE_COLOR: '0' },
    timeoutMs,
  };
}

function pnpmVerify(context: CommandContext): BuiltCommand {
  const windows = process.platform === 'win32';
  return {
    id: 'verify',
    label: 'pnpm verify',
    executable: windows ? (process.env.ComSpec ?? 'cmd.exe') : 'pnpm',
    // A fixed command with no user input. The user never supplies any part of this string.
    args: windows ? ['/d', '/s', '/c', 'pnpm verify'] : ['verify'],
    cwd: context.repoRoot,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
    timeoutMs: VERIFY_TIMEOUT_MS,
  };
}

function benchmarkBuild(context: CommandContext): BuiltCommand {
  const tsc = join(context.repoRoot, 'node_modules', 'typescript', 'bin', 'tsc');
  if (!existsSync(tsc)) {
    throw new Error('typescript is not installed in the repository (node_modules/typescript is missing).');
  }
  return {
    id: 'benchmark-build',
    label: 'Build benchmark',
    executable: process.execPath,
    args: [tsc, '-p', join(context.repoRoot, 'benchmark', 'tsconfig.json')],
    cwd: context.repoRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NO_COLOR: '1' },
    timeoutMs: 5 * 60 * 1000,
  };
}

/**
 * The allowlist. A command is built from structured inputs here; the renderer never supplies an
 * executable, a subcommand or a free-form argument string.
 */
export function buildCommand(request: CliRunRequest, context: CommandContext): BuiltCommand {
  const args = request.args;
  switch (request.command) {
    case 'tasks':
      return cliCommand(context, 'tasks', 'List tasks', ['tasks']);
    case 'check':
      return cliCommand(context, 'check', 'Check split and checksums', ['check']);
    case 'lint':
      return cliCommand(context, 'lint', 'Lint the corpus', ['lint']);
    case 'self-test':
      return cliCommand(context, 'self-test', 'Harness self-test', ['self-test'], 15 * 60 * 1000);
    case 'verify-live':
      return cliCommand(context, 'verify-live', 'Live wiring check', ['verify-live'], 10 * 60 * 1000);
    case 'harness-dir':
      return cliCommand(context, 'harness-dir', 'Validate harness', [
        'harness',
        '--dir',
        context.guard.resolve(required(args, 'dir')),
      ]);
    case 'harness-compose':
      return cliCommand(context, 'harness-compose', 'Compose harness', [
        'harness',
        '--compose',
        context.guard.resolve(required(args, 'base')),
        '--input',
        context.guard.resolve(required(args, 'input')),
        '--out',
        context.guard.resolve(required(args, 'out')),
      ]);
    case 'harness-library':
      return cliCommand(context, 'harness-library', 'Harness library', [
        'harness',
        '--library',
        context.guard.resolve(required(args, 'file')),
      ]);
    case 'outcomes':
      return cliCommand(context, 'outcomes', 'Analyse outcomes', [
        'outcomes',
        '--in',
        context.guard.resolve(required(args, 'in')),
        ...(optional(args, 'fit') === undefined
          ? []
          : ['--fit', context.guard.resolve(required(args, 'fit'))]),
      ]);
    case 'compare': {
      const extra: string[] = [];
      for (const flag of ['criterion', 'criterion-lower', 'ceiling', 'sets']) {
        const value = optional(args, flag);
        if (value !== undefined) {
          extra.push(`--${flag}`, value);
        }
      }
      return cliCommand(context, 'compare', 'Compare results', [
        'compare',
        '--left',
        context.guard.resolve(required(args, 'left')),
        '--right',
        context.guard.resolve(required(args, 'right')),
        ...extra,
      ]);
    }
    case 'route':
      return cliCommand(context, 'route', 'Route dev tasks', [
        'route',
        '--rules',
        context.guard.resolve(required(args, 'rules')),
      ]);
    case 'train':
      return cliCommand(context, 'train', 'Training pipeline', [
        'train',
        '--traces',
        context.guard.resolve(required(args, 'traces')),
        ...(optional(args, 'routes') === undefined
          ? []
          : ['--routes', context.guard.resolve(required(args, 'routes'))]),
        ...(optional(args, 'out') === undefined
          ? []
          : ['--out', context.guard.resolve(required(args, 'out'))]),
      ]);
    case 'benchmark-build':
      return benchmarkBuild(context);
    case 'verify':
      return pnpmVerify(context);
    default:
      throw new Error(`unknown command: ${String(request.command)}`);
  }
}
