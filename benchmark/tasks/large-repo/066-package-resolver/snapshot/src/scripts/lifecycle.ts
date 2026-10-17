import { PkgError } from '../errors.js';
import type { Manifest } from '../manifest/manifest.js';

export interface ScriptStep {
  /** The script this command comes from. */
  readonly script: string;
  readonly command: string;
}

export const INSTALL_EVENTS = ['preinstall', 'install', 'postinstall', 'prepare'] as const;

const RUN = /^(?:npm|pkgsolve)\s+run(?:-script)?\s+([^\s&|;]+)$/;

/** `$npm_package_name`, `${npm_package_version}` and `$npm_lifecycle_event` replaced. */
export function substitute(command: string, manifest: Manifest, event: string): string {
  const env: Record<string, string> = { npm_package_name: manifest.name, npm_package_version: manifest.version, npm_lifecycle_event: event };
  return command.replace(/\$\{?([a-z_]+)\}?/g, (whole, name: string) => env[name] ?? whole);
}

function hooks(script: string): boolean {
  return !script.startsWith('pre') && !script.startsWith('post');
}

/**
 * The commands `run <script>` executes: `pre<script>`, the script, `post<script>` (when defined). A command
 * part (split on `&&`) that runs another script (`npm run x`) is replaced by that script's own steps,
 * hooks included. A script that ends up running itself is an error.
 */
export function scriptPlan(manifest: Manifest, script: string): ScriptStep[] {
  if (manifest.scripts[script] === undefined) {
    throw new PkgError('invalid_args', `no script ${script}`);
  }
  const expand = (name: string, stack: readonly string[]): ScriptStep[] => {
    if (stack.includes(name)) {
      throw new PkgError('invalid_args', `scripts run each other in a cycle: ${[...stack, name].join(' -> ')}`);
    }
    const body = manifest.scripts[name];
    if (body === undefined) {
      throw new PkgError('invalid_args', `${stack[stack.length - 1] ?? name} runs a missing script ${name}`);
    }
    const out: ScriptStep[] = [];
    const own = (target: string) => {
      for (const part of (manifest.scripts[target] as string).split('&&').map((piece) => piece.trim()).filter((piece) => piece !== '')) {
        const reference = RUN.exec(part);
        if (reference !== null) {
          out.push(...expand(reference[1] as string, [...stack, name]));
        } else {
          out.push({ script: target, command: substitute(part, manifest, target) });
        }
      }
    };
    if (hooks(name) && manifest.scripts[`pre${name}`] !== undefined) {
      own(`pre${name}`);
    }
    own(name);
    if (hooks(name) && manifest.scripts[`post${name}`] !== undefined) {
      own(`post${name}`);
    }
    return out;
  };
  return expand(script, []);
}

/** The install-time scripts the manifest defines, in the order npm runs them. */
export function installScripts(manifest: Manifest): ScriptStep[] {
  return INSTALL_EVENTS.filter((event) => manifest.scripts[event] !== undefined).map((event) => ({ script: event, command: substitute(manifest.scripts[event] as string, manifest, event) }));
}
