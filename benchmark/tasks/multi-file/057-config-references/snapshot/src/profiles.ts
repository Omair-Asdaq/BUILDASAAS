import type { ConfigFile } from './config.js';
import { ConfigError } from './errors.js';

const PROFILE = /^[a-z][a-z0-9-]*$/;

/**
 * The files a profile loads, in order: the base file `app.conf`, then `app.<profile>.conf`, then
 * `app.<profile>.local.conf`, each only when present. Local files hold one developer's own values and are never
 * committed.
 */
export function filesForProfile(profile: string, available: readonly ConfigFile[], base = 'app'): ConfigFile[] {
  if (!PROFILE.test(profile)) {
    throw new ConfigError('invalid_config', `'${profile}' is not a profile like staging`);
  }
  const wanted = [`${base}.conf`, `${base}.${profile}.conf`, `${base}.${profile}.local.conf`];
  return wanted.flatMap((name) => available.filter((file) => file.name === name));
}

/** The profiles the files define, sorted: `staging` for `app.staging.conf`. */
export function profilesOf(available: readonly ConfigFile[], base = 'app'): string[] {
  const pattern = new RegExp(`^${base}\\.([a-z][a-z0-9-]*)\\.conf$`);
  const profiles = new Set<string>();
  for (const file of available) {
    const match = pattern.exec(file.name);
    if (match !== null) {
      profiles.add(match[1]);
    }
  }
  return [...profiles].sort();
}
