import { GitError } from '../errors.js';
import { decorations } from '../repo/branches.js';
import type { Repository } from '../repo/repository.js';
import type { ResetMode } from '../repo/reset.js';
import { formatStatus } from '../repo/status.js';
import type { Status } from '../repo/status.js';
import { clean, describe, grep, shortlog } from '../repo/tools.js';
import { move, restore } from '../repo/move.js';
import { formatMedium, formatOneline } from '../history/log.js';
import { abbreviate } from '../util/hash.js';
import { subjectOf } from '../util/text.js';
import { expectPositionals, parseArgs } from './args.js';

export interface CliResult {
  readonly exitCode: number;
  readonly output: string;
}

type Handler = (repo: Repository, argv: readonly string[]) => CliResult | string;

function committed(repo: Repository, id: string, root: boolean): string {
  const where = repo.currentBranch() ?? 'detached HEAD';
  return `[${where}${root ? ' (root-commit)' : ''} ${abbreviate(id)}] ${subjectOf(repo.store.commit(id).message)}`;
}

function conflictReport(paths: readonly string[], advice: string): CliResult {
  return { exitCode: 1, output: [...paths.map((path) => `CONFLICT (content): Merge conflict in ${path}`), advice].join('\n') };
}

function headLine(repo: Repository): string {
  const head = repo.head();
  return head === undefined ? 'HEAD is unborn' : `HEAD is now at ${abbreviate(head)} ${subjectOf(repo.store.commit(head).message)}`;
}

const SHORT: Readonly<Record<string, string>> = { added: 'A', deleted: 'D', modified: 'M', 'mode changed': 'T' };

/** `XY path`: X the staged change, Y the unstaged one; `??` for untracked files. */
export function formatShortStatus(state: Status): string {
  const paths = new Set([...state.staged.map((change) => change.path), ...state.unstaged.map((change) => change.path)]);
  const lines = [...paths].sort().map((path) => {
    const x = state.staged.find((change) => change.path === path);
    const y = state.unstaged.find((change) => change.path === path);
    return `${x === undefined ? ' ' : SHORT[x.kind]}${y === undefined ? ' ' : SHORT[y.kind]} ${path}`;
  });
  return [...lines, ...state.untracked.map((path) => `?? ${path}`)].join('\n');
}

const COMMANDS: Readonly<Record<string, Handler>> = {
  add(repo, argv) {
    repo.add(expectPositionals('add', parseArgs('add', argv), 1, Number.POSITIVE_INFINITY));
    return '';
  },
  rm(repo, argv) {
    const parsed = parseArgs('rm', argv, { flags: { '--cached': 'cached' } });
    repo.rm([...expectPositionals('rm', parsed, 0, Number.POSITIVE_INFINITY), ...parsed.paths], { cached: parsed.flags.has('cached') });
    return '';
  },
  commit(repo, argv) {
    const parsed = parseArgs('commit', argv, { flags: { '--amend': 'amend', '--allow-empty': 'allow-empty' }, values: { '-m': 'message', '--message': 'message' } });
    expectPositionals('commit', parsed, 0, 0);
    const message = parsed.values.get('message');
    if (message === undefined && repo.refs.get('MERGE_HEAD') === undefined && repo.refs.get('CHERRY_PICK_HEAD') === undefined) {
      throw new GitError('invalid_args', 'commit needs a message (-m)');
    }
    const root = repo.head() === undefined;
    const id = repo.commit(message, { amend: parsed.flags.has('amend'), allowEmpty: parsed.flags.has('allow-empty') });
    return committed(repo, id, root);
  },
  status(repo, argv) {
    const parsed = parseArgs('status', argv, { flags: { '-s': 'short', '--short': 'short' } });
    expectPositionals('status', parsed, 0, 0);
    return parsed.flags.has('short') ? formatShortStatus(repo.status()) : formatStatus(repo.status());
  },
  diff(repo, argv) {
    const parsed = parseArgs('diff', argv, { flags: { '--staged': 'staged', '--cached': 'staged', '--stat': 'stat' } });
    const [from, to] = expectPositionals('diff', parsed, 0, 2);
    return repo.diff({ staged: parsed.flags.has('staged'), stat: parsed.flags.has('stat'), from, to, paths: parsed.paths });
  },
  log(repo, argv) {
    const parsed = parseArgs('log', argv, { flags: { '--oneline': 'oneline', '--first-parent': 'first-parent' }, values: { '-n': 'max', '--max-count': 'max' } });
    const [rev] = expectPositionals('log', parsed, 0, 1);
    const max = parsed.values.get('max');
    if (max !== undefined && !/^\d+$/.test(max)) {
      throw new GitError('invalid_args', `log: -n takes a number, not ${max}`);
    }
    const entries = repo.log({ rev, firstParent: parsed.flags.has('first-parent'), max: max === undefined ? undefined : Number(max), path: parsed.paths[0] });
    return parsed.flags.has('oneline') ? formatOneline(entries, decorations(repo)) : formatMedium(entries);
  },
  show(repo, argv) {
    const [rev] = expectPositionals('show', parseArgs('show', argv), 0, 1);
    return repo.show(rev ?? 'HEAD');
  },
  branch(repo, argv) {
    const parsed = parseArgs('branch', argv, { flags: { '-d': 'delete', '--delete': 'delete', '-D': 'force-delete', '-m': 'move', '-f': 'force', '--force': 'force' } });
    const args = expectPositionals('branch', parsed, 0, 2);
    if (parsed.flags.has('delete') || parsed.flags.has('force-delete')) {
      const name = args[0];
      if (name === undefined) {
        throw new GitError('invalid_args', 'branch -d needs a branch name');
      }
      const id = repo.refs.get(`refs/heads/${name}`);
      repo.deleteBranch(name, parsed.flags.has('force-delete'));
      return `Deleted branch ${name} (was ${abbreviate(id ?? '')}).`;
    }
    if (parsed.flags.has('move')) {
      const [from, to] = args.length === 2 ? args : [repo.currentBranch() ?? '', args[0] ?? ''];
      repo.renameBranch(from as string, to as string);
      return '';
    }
    if (args.length === 0) {
      return repo
        .branches()
        .map((info) => `${info.current ? '*' : ' '} ${info.name}`)
        .join('\n');
    }
    repo.branch(args[0] as string, args[1] ?? 'HEAD', parsed.flags.has('force'));
    return '';
  },
  tag(repo, argv) {
    const parsed = parseArgs('tag', argv, { flags: { '-d': 'delete', '--delete': 'delete' } });
    const args = expectPositionals('tag', parsed, 0, 2);
    if (parsed.flags.has('delete')) {
      repo.deleteTag(args[0] ?? '');
      return `Deleted tag '${args[0]}'`;
    }
    if (args.length === 0) {
      return repo.tags().join('\n');
    }
    repo.tag(args[0] as string, args[1] ?? 'HEAD');
    return '';
  },
  checkout(repo, argv) {
    const parsed = parseArgs('checkout', argv, { flags: { '-f': 'force', '--force': 'force', '--ours': 'ours', '--theirs': 'theirs' }, values: { '-b': 'create' } });
    if (parsed.flags.has('ours') || parsed.flags.has('theirs')) {
      const paths = [...parsed.positionals, ...parsed.paths];
      if (paths.length === 0 || (parsed.flags.has('ours') && parsed.flags.has('theirs'))) {
        throw new GitError('invalid_args', 'checkout takes one of --ours and --theirs, and paths');
      }
      for (const path of paths) {
        repo.checkoutStage(path, parsed.flags.has('ours') ? 'ours' : 'theirs');
      }
      return '';
    }
    if (parsed.separator) {
      const [rev] = expectPositionals('checkout', parsed, 0, 1);
      repo.checkoutPaths(parsed.paths, rev);
      return '';
    }
    const create = parsed.values.get('create');
    if (create !== undefined) {
      expectPositionals('checkout', parsed, 0, 0);
      repo.checkout(create, { create: true, force: parsed.flags.has('force') });
      return `Switched to a new branch '${create}'`;
    }
    const [target] = expectPositionals('checkout', parsed, 1, 1) as [string];
    repo.checkout(target, { force: parsed.flags.has('force') });
    return repo.currentBranch() === target ? `Switched to branch '${target}'` : headLine(repo);
  },
  switch(repo, argv) {
    const parsed = parseArgs('switch', argv, { values: { '-c': 'create', '--create': 'create' } });
    const create = parsed.values.get('create');
    if (create !== undefined) {
      expectPositionals('switch', parsed, 0, 0);
      repo.checkout(create, { create: true });
      return `Switched to a new branch '${create}'`;
    }
    const [target] = expectPositionals('switch', parsed, 1, 1) as [string];
    if (repo.refs.get(`refs/heads/${target}`) === undefined) {
      throw new GitError('unknown_branch', `no branch named '${target}'`);
    }
    repo.checkout(target);
    return `Switched to branch '${target}'`;
  },
  reset(repo, argv) {
    const parsed = parseArgs('reset', argv, { flags: { '--soft': 'soft', '--mixed': 'mixed', '--hard': 'hard' } });
    const [rev] = expectPositionals('reset', parsed, 0, 1);
    const modes = (['soft', 'mixed', 'hard'] as const).filter((mode) => parsed.flags.has(mode));
    if (modes.length > 1) {
      throw new GitError('invalid_args', 'reset takes one of --soft, --mixed and --hard');
    }
    const mode: ResetMode = modes[0] ?? 'mixed';
    repo.reset(rev ?? 'HEAD', mode);
    return mode === 'hard' ? headLine(repo) : '';
  },
  stash(repo, argv) {
    const [sub = 'push', ...rest] = argv[0] !== undefined && !argv[0].startsWith('-') ? argv : ['push', ...argv];
    const parsed = parseArgs(`stash ${sub}`, rest, { values: { '-m': 'message', '--message': 'message' } });
    const index = (): number => {
      const [n] = expectPositionals(`stash ${sub}`, parsed, 0, 1);
      const match = n === undefined ? ['0', '0'] : /^(?:stash@\{)?(\d+)\}?$/.exec(n);
      if (match === null) {
        throw new GitError('invalid_args', `'${n}' is not a stash`);
      }
      return Number(match[1]);
    };
    switch (sub) {
      case 'push':
      case 'save':
        return `Saved working directory and index state ${repo.stashPush(parsed.values.get('message')).message}`;
      case 'list':
        return repo.stashList().join('\n');
      case 'apply':
        repo.stashApply(index());
        return '';
      case 'pop': {
        const n = index();
        repo.stashPop(n);
        return `Dropped stash@{${n}}`;
      }
      case 'drop': {
        const n = index();
        repo.stashDrop(n);
        return `Dropped stash@{${n}}`;
      }
      default:
        throw new GitError('invalid_args', `unknown stash command ${sub}`);
    }
  },
  blame(repo, argv) {
    const parsed = parseArgs('blame', argv);
    const [path, rev] = expectPositionals('blame', parsed, 1, 2) as [string, string | undefined];
    const lines = repo.blame(path, rev ?? 'HEAD');
    const width = Math.max(0, ...lines.map((line) => line.author.length));
    const digits = String(lines.length).length;
    return lines.map((line) => `${abbreviate(line.commit)} (${line.author.padEnd(width)} ${line.time} ${String(line.line).padStart(digits)}) ${line.content.replace(/\n$/, '')}`).join('\n');
  },
  'cherry-pick'(repo, argv) {
    const parsed = parseArgs('cherry-pick', argv, { flags: { '--abort': 'abort' } });
    if (parsed.flags.has('abort')) {
      expectPositionals('cherry-pick', parsed, 0, 0);
      repo.cherryPickAbort();
      return '';
    }
    const [rev] = expectPositionals('cherry-pick', parsed, 1, 1) as [string];
    const result = repo.cherryPick(rev);
    if (result.kind === 'conflict') {
      return conflictReport(result.conflicts, 'could not apply the commit; fix conflicts and then commit the result.');
    }
    return committed(repo, result.commit, false);
  },
  merge(repo, argv) {
    const parsed = parseArgs('merge', argv, {
      flags: { '--ff-only': 'ff-only', '--no-ff': 'no-ff', '--abort': 'abort', '--continue': 'continue' },
      values: { '-m': 'message', '--message': 'message' },
    });
    if (parsed.flags.has('abort')) {
      expectPositionals('merge', parsed, 0, 0);
      repo.mergeAbort();
      return '';
    }
    if (parsed.flags.has('continue')) {
      expectPositionals('merge', parsed, 0, 0);
      return committed(repo, repo.mergeContinue(), false);
    }
    const [branch] = expectPositionals('merge', parsed, 1, 1) as [string];
    const before = repo.head();
    const result = repo.merge(branch, { fastForwardOnly: parsed.flags.has('ff-only'), noFastForward: parsed.flags.has('no-ff'), message: parsed.values.get('message') });
    switch (result.kind) {
      case 'up-to-date':
        return 'Already up to date.';
      case 'fast-forward':
        return `Updating ${abbreviate(before ?? '0000000')}..${abbreviate(result.commit)}\nFast-forward`;
      case 'merge':
        return "Merge made by the 'ort' strategy.";
      case 'conflict':
        return conflictReport(result.conflicts, 'Automatic merge failed; fix conflicts and then commit the result.');
    }
  },
  clean(repo, argv) {
    const parsed = parseArgs('clean', argv, { flags: { '-n': 'dry-run', '--dry-run': 'dry-run', '-f': 'force', '--force': 'force', '-x': 'ignored' } });
    if (!parsed.flags.has('dry-run') && !parsed.flags.has('force')) {
      throw new GitError('invalid_args', 'clean refuses to delete files without -f (or -n to list them)');
    }
    const paths = clean(repo, { dryRun: parsed.flags.has('dry-run'), ignored: parsed.flags.has('ignored'), paths: [...parsed.positionals, ...parsed.paths] });
    return paths.map((path) => `${parsed.flags.has('dry-run') ? 'Would remove' : 'Removing'} ${path}`).join('\n');
  },
  grep(repo, argv) {
    const parsed = parseArgs('grep', argv, { flags: { '-i': 'ignore-case', '--ignore-case': 'ignore-case', '-n': 'line-number' } });
    const [pattern, rev] = expectPositionals('grep', parsed, 1, 2) as [string, string | undefined];
    const matches = grep(repo, pattern, { rev, ignoreCase: parsed.flags.has('ignore-case') });
    const prefix = rev === undefined ? '' : `${rev}:`;
    const lines = matches.map((match) => `${prefix}${match.path}:${parsed.flags.has('line-number') ? `${match.line}:` : ''}${match.text}`);
    return lines.length === 0 ? { exitCode: 1, output: '' } : lines.join('\n');
  },
  describe(repo, argv) {
    const [rev] = expectPositionals('describe', parseArgs('describe', argv), 0, 1);
    return describe(repo, rev ?? 'HEAD');
  },
  shortlog(repo, argv) {
    const parsed = parseArgs('shortlog', argv, { flags: { '-s': 'summary', '--summary': 'summary' } });
    const [rev] = expectPositionals('shortlog', parsed, 0, 1);
    return shortlog(repo, rev ?? 'HEAD')
      .map((group) =>
        parsed.flags.has('summary') ? `${String(group.subjects.length).padStart(6)}\t${group.author}` : `${group.author} (${group.subjects.length}):\n${group.subjects.map((subject) => `      ${subject}`).join('\n')}\n`,
      )
      .join('\n');
  },
  mv(repo, argv) {
    const parsed = parseArgs('mv', argv, { flags: { '-f': 'force', '--force': 'force' } });
    const [from, to] = expectPositionals('mv', parsed, 2, 2) as [string, string];
    move(repo, from, to, parsed.flags.has('force'));
    return '';
  },
  restore(repo, argv) {
    const parsed = parseArgs('restore', argv, { flags: { '--staged': 'staged', '-S': 'staged' }, values: { '--source': 'source', '-s': 'source' } });
    const paths = [...parsed.positionals, ...parsed.paths];
    if (paths.length === 0) {
      throw new GitError('invalid_args', 'restore needs at least one path');
    }
    restore(repo, paths, { staged: parsed.flags.has('staged'), source: parsed.values.get('source') });
    return '';
  },
  'rev-parse'(repo, argv) {
    const [expr] = expectPositionals('rev-parse', parseArgs('rev-parse', argv), 1, 1) as [string];
    return repo.revParse(expr);
  },
  config(repo, argv) {
    const parsed = parseArgs('config', argv, { flags: { '--list': 'list', '-l': 'list', '--unset': 'unset' } });
    if (parsed.flags.has('list')) {
      return repo.config
        .entries()
        .map(([key, value]) => `${key}=${value}`)
        .join('\n');
    }
    const args = expectPositionals('config', parsed, 1, 2);
    if (parsed.flags.has('unset')) {
      return repo.config.unset(args[0] as string) ? '' : { exitCode: 5, output: '' };
    }
    if (args.length === 2) {
      repo.config.set(args[0] as string, args[1] as string);
      return '';
    }
    const value = repo.config.get(args[0] as string);
    return value === undefined ? { exitCode: 1, output: '' } : value;
  },
};

/** Runs a command line (without the program name) against a repository. */
export function runCli(repo: Repository, argv: readonly string[]): CliResult {
  const [name, ...rest] = argv;
  try {
    const handler = name === undefined ? undefined : COMMANDS[name];
    if (handler === undefined) {
      throw new GitError('invalid_args', name === undefined ? 'no command' : `'${name}' is not a command`);
    }
    const result = handler(repo, rest);
    return typeof result === 'string' ? { exitCode: 0, output: result } : result;
  } catch (error) {
    if (error instanceof GitError) {
      return { exitCode: error.code === 'invalid_args' ? 129 : 128, output: `fatal: ${error.message}` };
    }
    throw error;
  }
}
