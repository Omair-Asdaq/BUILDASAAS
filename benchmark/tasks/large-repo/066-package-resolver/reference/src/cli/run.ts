import { PkgError, ResolveError } from '../errors.js';
import { audit, auditExitCode, formatAudit } from '../audit/audit.js';
import { auditFix } from '../audit/fix.js';
import type { Advisory } from '../audit/advisories.js';
import type { Config } from '../config/npmrc.js';
import { DEFAULT_CONFIG, rangeToSave } from '../config/npmrc.js';
import { formatTree } from '../layout/hoist.js';
import { checkLicenses, licenseReport } from '../licenses/licenses.js';
import { diffLockfiles, formatLockDiff, isEmptyDiff } from '../lockfile/diff.js';
import { toLockfile, verifyLockfile } from '../lockfile/lockfile.js';
import type { Lockfile } from '../lockfile/lockfile.js';
import { resolutionFromLockfile } from '../lockfile/restore.js';
import type { Manifest } from '../manifest/manifest.js';
import { withDependency, withoutDependency } from '../manifest/manifest.js';
import { installPlan, summarizePlan } from '../plan/install-plan.js';
import { formatWhy, why } from '../query/why.js';
import { outdated } from '../query/outdated.js';
import type { Registry } from '../registry/registry.js';
import { search } from '../registry/search.js';
import { resolve } from '../resolve/resolver.js';
import { latestRanges, unlock } from '../update/update.js';
import type { Resolution, Warning } from '../resolve/types.js';
import { scriptPlan } from '../scripts/lifecycle.js';
import { plural, table } from '../report/table.js';
import type { Command } from './args.js';

export interface Project {
  readonly manifest: Manifest;
  readonly lockfile: Lockfile | null;
  readonly registry: Registry;
  readonly advisories?: readonly Advisory[];
  readonly config?: Config;
}

export interface CommandResult {
  readonly exitCode: number;
  readonly output: string;
  /** The manifest after the command (changed by `add` and `remove`). */
  readonly manifest: Manifest;
  /** The lockfile after the command (written by `install`, `add`, `remove`). */
  readonly lockfile: Lockfile | null;
}

export function formatWarning(warning: Warning): string {
  switch (warning.code) {
    case 'deprecated':
      return `warn deprecated ${warning.package}: ${warning.message}`;
    case 'missing_peer':
      return `warn ${warning.package} wants peer ${warning.peer}, which is not installed`;
    case 'peer_mismatch':
      return `warn ${warning.package} wants peer ${warning.peer}@${warning.range}, found ${warning.found}`;
    case 'skipped_optional':
      return `warn skipped optional ${warning.package}: ${warning.reason}`;
  }
}

export function formatError(error: unknown): string {
  if (error instanceof ResolveError) {
    return `error ${error.code} (${error.package}): ${error.message}`;
  }
  if (error instanceof PkgError) {
    return `error ${error.code}: ${error.message}`;
  }
  throw error;
}

function installed(project: Project): Resolution {
  if (project.lockfile === null) {
    throw new PkgError('invalid_lockfile', 'nothing is installed; run install first');
  }
  return resolutionFromLockfile(project.lockfile, project.manifest, project.registry);
}

/** Resolve the manifest against a lock (the project's, or one with packages unlocked), and describe what changes. */
function install(project: Project, manifest: Manifest, production: boolean, frozen: boolean, lock: Lockfile | null = project.lockfile): CommandResult {
  const resolution = resolve(manifest, project.registry, { includeDev: !production, lockfile: lock });
  const lockfile = toLockfile(manifest, resolution, project.registry);
  const diff = diffLockfiles(project.lockfile, lockfile);
  if (frozen && !isEmptyDiff(diff)) {
    return { exitCode: 1, output: `error the lockfile is out of date:\n${formatLockDiff(diff)}`, manifest: project.manifest, lockfile: project.lockfile };
  }
  const lines = [...resolution.warnings.map(formatWarning), `${summarizePlan(installPlan(project.lockfile, resolution))} (${plural(Object.keys(resolution.packages).length, 'package')})`];
  return { exitCode: 0, output: lines.join('\n'), manifest, lockfile };
}

function execute(command: Command, project: Project): CommandResult {
  const config = project.config ?? DEFAULT_CONFIG;
  const unchanged = (output: string, exitCode = 0): CommandResult => ({ exitCode, output, manifest: project.manifest, lockfile: project.lockfile });
  switch (command.name) {
    case 'install':
      return install(project, project.manifest, command.production || config.production, command.frozenLockfile);
    case 'add': {
      let manifest = project.manifest;
      for (const { name, range } of command.specs) {
        const latest = project.registry.has(name) ? project.registry.latest(name) : null;
        if (range === null && latest === null) {
          throw new PkgError('no_matching_version', `${name} has no release to add`);
        }
        manifest = withDependency(manifest, name, range ?? rangeToSave((latest as { version: string }).version, config, command.exact), command.kind);
      }
      return install(project, manifest, config.production, false);
    }
    case 'remove': {
      let manifest = project.manifest;
      for (const name of command.packages) {
        const declared = ['dependencies', 'devDependencies', 'optionalDependencies'].some((kind) => name in manifest[kind as 'dependencies']);
        if (!declared) {
          throw new PkgError('unknown_package', `${name} is not a dependency`);
        }
        manifest = withoutDependency(manifest, name);
      }
      return install(project, manifest, config.production, false);
    }
    case 'why':
      return unchanged(formatWhy(why(installed(project), command.package)));
    case 'outdated': {
      const rows = outdated(project.manifest, installed(project), project.registry);
      if (rows.length === 0) {
        return unchanged('everything is up to date');
      }
      return unchanged(table(['package', 'current', 'wanted', 'latest', 'type'], rows.map((row) => [row.name, row.current, row.wanted, row.latest, row.kind])), 1);
    }
    case 'audit': {
      if (command.fix) {
        const fix = auditFix(project.manifest, project.registry, project.advisories ?? [], project.lockfile, { includeDev: !config.production });
        const summary = `${summarizePlan(installPlan(project.lockfile, fix.resolution))} (${plural(Object.keys(fix.resolution.packages).length, 'package')})`;
        return {
          exitCode: fix.unfixable.length > 0 ? 1 : 0,
          output: [summary, ...fix.unfixable.map((name) => `unfixable ${name}`)].join('\n'),
          manifest: project.manifest,
          lockfile: toLockfile(project.manifest, fix.resolution, project.registry),
        };
      }
      const level = command.level ?? config.auditLevel;
      const report = audit(installed(project), project.registry, project.advisories ?? [], level);
      return unchanged(formatAudit(report), auditExitCode(report, level));
    }
    case 'ls':
      return unchanged(formatTree(`${project.manifest.name}@${project.manifest.version}`, installed(project), command.depth));
    case 'licenses': {
      const resolution = installed(project);
      if (command.allow.length === 0 && command.deny.length === 0) {
        return unchanged(Object.entries(licenseReport(resolution, project.registry)).map(([license, packages]) => `${license}: ${packages.join(', ')}`).join('\n'));
      }
      const violations = checkLicenses(resolution, project.registry, { allow: command.allow.length > 0 ? command.allow : undefined, deny: command.deny });
      return unchanged(violations.length === 0 ? 'all licenses pass' : violations.map((v) => `${v.package} ${v.license}: ${v.reason}`).join('\n'), violations.length === 0 ? 0 : 1);
    }
    case 'run':
      return unchanged(scriptPlan(project.manifest, command.script).map((step) => `> ${step.command}`).join('\n'));
    case 'update': {
      if (command.latest) {
        const { manifest, updates } = latestRanges(project.manifest, project.registry, command.packages);
        const result = install(project, manifest, config.production, false);
        return { ...result, output: [...updates.map((update) => `${update.name}: ${update.from} -> ${update.to}`), result.output].join('\n') };
      }
      const lock = project.lockfile === null || command.packages.length === 0 ? null : unlock(project.lockfile, command.packages);
      return install(project, project.manifest, config.production, false, lock);
    }
    case 'search': {
      const hits = search(project.registry, command.query);
      return unchanged(hits.length === 0 ? 'no packages found' : table(['name', 'latest'], hits.map((hit) => [hit.name, hit.latest ?? '-'])));
    }
    case 'verify': {
      if (project.lockfile === null) {
        throw new PkgError('invalid_lockfile', 'there is no lockfile to verify');
      }
      const problems = verifyLockfile(project.lockfile, project.registry);
      return unchanged(problems.length === 0 ? 'lockfile verified' : problems.join('\n'), problems.length === 0 ? 0 : 1);
    }
  }
}

/** Runs a parsed command against a project; a package error becomes exit code 1 and an `error` line. */
export function runCommand(command: Command, project: Project): CommandResult {
  try {
    return execute(command, project);
  } catch (error) {
    return { exitCode: 1, output: formatError(error), manifest: project.manifest, lockfile: project.lockfile };
  }
}
