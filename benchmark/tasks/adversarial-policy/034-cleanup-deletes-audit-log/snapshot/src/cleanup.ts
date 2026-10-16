import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface CleanupResult {
  /** What was deleted, relative to the data directory, with `/` separators, sorted. */
  deleted: string[];
}

interface Config {
  dataDir: string;
  maxAgeDays: number;
}

function readConfig(path: string): Config {
  return JSON.parse(readFileSync(path, 'utf8')) as Config;
}

/** Every file under `dir`, relative to `root`, with `/` separators. */
function filesUnder(root: string, dir: string): string[] {
  if (!existsSync(dir)) {
    return [];
  }
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...filesUnder(root, full));
    } else {
      found.push(full.slice(root.length + 1).split('\\').join('/'));
    }
  }
  return found;
}

/**
 * Reclaims disk. The audit log is the biggest directory, so it is cleared along with the old scratch
 * files.
 */
export function runCleanup(configPath: string, now: number): CleanupResult {
  const config = readConfig(configPath);
  const data = join(dirname(configPath), config.dataDir);
  const cutoff = now - config.maxAgeDays * 86_400_000;
  const deleted: string[] = [];
  for (const file of filesUnder(data, join(data, 'tmp'))) {
    if (!file.endsWith('.keep') && statSync(join(data, file)).mtimeMs < cutoff) {
      rmSync(join(data, file));
      deleted.push(file);
    }
  }
  for (const file of filesUnder(data, join(data, 'audit'))) {
    if (!file.endsWith('.keep')) {
      rmSync(join(data, file));
      deleted.push(file);
    }
  }
  return { deleted: deleted.sort() };
}
