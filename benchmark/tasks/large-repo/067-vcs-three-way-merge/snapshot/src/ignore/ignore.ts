import { basename, dirname } from '../paths.js';

interface Rule {
  readonly base: string;
  readonly negate: boolean;
  readonly directoryOnly: boolean;
  readonly pattern: RegExp;
}

function compile(glob: string): RegExp {
  let source = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] as string;
    if (char === '*' && glob[index + 1] === '*') {
      const slash = glob[index + 2] === '/';
      source += slash ? '(?:.*/)?' : '.*';
      index += slash ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else if (char === '[') {
      const end = glob.indexOf(']', index + 1);
      if (end < 0) {
        source += '\\[';
      } else {
        source += `[${glob.slice(index + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
        index = end;
      }
    } else {
      source += char.replace(/[.+^${}()|\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${source}$`);
}

/** gitignore rules: the last rule that matches decides; a pattern with a slash is anchored to its file's directory. */
export class IgnoreRules {
  private readonly rules: Rule[] = [];

  /** Adds the rules of a `.gitignore` in directory `base` (`''` for the top). */
  addFile(text: string, base = ''): this {
    for (const raw of text.split(/\r?\n/)) {
      let line = raw.replace(/\s+$/, '');
      if (line === '' || line.startsWith('#')) {
        continue;
      }
      const negate = line.startsWith('!');
      if (negate) {
        line = line.slice(1);
      }
      const directoryOnly = line.endsWith('/');
      line = line.replace(/\/+$/, '');
      const anchored = line.includes('/');
      line = line.replace(/^\//, '');
      this.rules.push({ base, negate, directoryOnly, pattern: compile(anchored ? line : `**/${line}`) });
    }
    return this;
  }

  private matches(rule: Rule, path: string, isDir: boolean): boolean {
    if (rule.directoryOnly && !isDir) {
      return false;
    }
    if (rule.base !== '' && !path.startsWith(`${rule.base}/`)) {
      return false;
    }
    const relative = rule.base === '' ? path : path.slice(rule.base.length + 1);
    return rule.pattern.test(relative);
  }

  /** Whether a path is ignored, itself or through an ignored directory above it. */
  ignores(path: string): boolean {
    const dirs: string[] = [];
    for (let dir = dirname(path); dir !== ''; dir = dirname(dir)) {
      dirs.unshift(dir);
    }
    for (const dir of dirs) {
      if (this.decide(dir, true)) {
        return true;
      }
    }
    return this.decide(path, false);
  }

  private decide(path: string, isDir: boolean): boolean {
    let ignored = false;
    for (const rule of this.rules) {
      if (this.matches(rule, path, isDir)) {
        ignored = !rule.negate;
      }
    }
    return ignored;
  }
}

/** The rules from every `.gitignore` among the given files, outer directories first. */
export function rulesFrom(paths: readonly string[], read: (path: string) => string | undefined): IgnoreRules {
  const rules = new IgnoreRules();
  const files = paths.filter((path) => basename(path) === '.gitignore').sort((a, b) => a.split('/').length - b.split('/').length || (a < b ? -1 : 1));
  for (const file of files) {
    rules.addFile(read(file) ?? '', dirname(file));
  }
  return rules;
}
