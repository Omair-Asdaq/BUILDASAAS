import { GitError } from '../errors.js';
import { Repository } from '../repo/repository.js';
import type { RepositoryOptions } from '../repo/repository.js';
import { TickClock } from '../util/clock.js';

export const USER = '[user]\n\tname = Ada Lovelace\n\temail = ada@example.com\n';

/** An empty repository with a ticking clock and a user configured. */
export function newRepo(options: RepositoryOptions = {}): Repository {
  return Repository.init({ clock: new TickClock(), config: USER, ...options });
}

/** Writes files (`null` deletes one), stages exactly those paths and commits them. */
export function commitFiles(repo: Repository, files: Readonly<Record<string, string | null>>, message: string): string {
  for (const [path, content] of Object.entries(files)) {
    if (content === null) {
      repo.remove(path);
    } else {
      repo.write(path, content);
    }
  }
  repo.add(Object.keys(files));
  return repo.commit(message);
}

/** The code of the GitError a call throws, or undefined when it does not throw. */
export function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof GitError) {
      return error.code;
    }
    throw error;
  }
  return undefined;
}

/** A file's lines joined with newlines, the last one ended too. */
export function lines(...items: string[]): string {
  return items.map((item) => `${item}\n`).join('');
}
