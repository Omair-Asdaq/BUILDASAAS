import { GitError } from '../errors.js';
import type { Mode } from '../objects/types.js';
import { comparePaths, dirname, normalizePath } from '../paths.js';

interface File {
  readonly content: string;
  readonly executable: boolean;
}

/** The working tree: files as edited, kept in memory. */
export class WorkTree {
  private readonly files = new Map<string, File>();

  /** Writes a file; the executable bit stays as it was unless given. */
  write(path: string, content: string, executable?: boolean): void {
    const clean = normalizePath(path);
    for (let dir = dirname(clean); dir !== ''; dir = dirname(dir)) {
      if (this.files.has(dir)) {
        throw new GitError('invalid_path', `${clean}: ${dir} is a file`);
      }
    }
    if (this.paths().some((other) => other.startsWith(`${clean}/`))) {
      throw new GitError('invalid_path', `${clean} is a directory`);
    }
    this.files.set(clean, { content, executable: executable ?? this.files.get(clean)?.executable ?? false });
  }

  read(path: string): string | undefined {
    return this.files.get(normalizePath(path))?.content;
  }

  exists(path: string): boolean {
    return this.files.has(normalizePath(path));
  }

  mode(path: string): Mode | undefined {
    const file = this.files.get(normalizePath(path));
    return file === undefined ? undefined : file.executable ? '100755' : '100644';
  }

  setExecutable(path: string, executable: boolean): void {
    const clean = normalizePath(path);
    const file = this.files.get(clean);
    if (file === undefined) {
      throw new GitError('invalid_path', `no file ${clean}`);
    }
    this.files.set(clean, { ...file, executable });
  }

  remove(path: string): boolean {
    return this.files.delete(normalizePath(path));
  }

  /** Every file, sorted. */
  paths(): string[] {
    return [...this.files.keys()].sort(comparePaths);
  }

  /** Files under a directory (`''` for all). */
  under(dir: string): string[] {
    const clean = dir === '' || dir === '.' ? '' : normalizePath(dir);
    return this.paths().filter((path) => clean === '' || path === clean || path.startsWith(`${clean}/`));
  }
}
