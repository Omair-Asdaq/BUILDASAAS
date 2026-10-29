/** Files every tarball has, whatever `files` says (matched on the base name, any case, at the top). */
const ALWAYS = [/^package\.json$/i, /^readme(\.[^/]*)?$/i, /^licen[cs]e(\.[^/]*)?$/i, /^changelog(\.[^/]*)?$/i];

/** Files no tarball has. */
const NEVER = [/(^|\/)\.git(\/|$)/, /(^|\/)node_modules(\/|$)/, /(^|\/)\.npmrc$/, /(^|\/)package-lock\.json$/, /(^|\/)\.DS_Store$/, /\.orig$/];

interface Rule {
  readonly negate: boolean;
  readonly pattern: RegExp;
}

/** A gitignore-style glob as a regular expression: `*` within a segment, `**` across them, `?` one character. */
export function globToRegExp(glob: string): RegExp {
  let anchored = glob.startsWith('/');
  let body = anchored ? glob.slice(1) : glob;
  const directory = body.endsWith('/');
  body = body.replace(/\/+$/, '');
  if (body.includes('/')) {
    anchored = true;
  }
  let source = '';
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index] as string;
    if (char === '*' && body[index + 1] === '*') {
      source += '.*';
      index += body[index + 2] === '/' ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`${anchored ? '^' : '(^|/)'}${source}${directory ? '/' : '(/|$)'}`);
}

/** Parses `.npmignore` text: comments, blank lines, `!` negations. */
export function parseIgnore(text: string): Rule[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
    .map((line) => (line.startsWith('!') ? { negate: true, pattern: globToRegExp(line.slice(1)) } : { negate: false, pattern: globToRegExp(line) }));
}

/** Whether the last matching rule ignores the path. */
export function isIgnored(path: string, rules: readonly Rule[]): boolean {
  let ignored = false;
  for (const rule of rules) {
    if (rule.pattern.test(path)) {
      ignored = !rule.negate;
    }
  }
  return ignored;
}

/**
 * The project files a published tarball holds, sorted: those matching the manifest's `files` patterns (all
 * files when there are none), minus what `.npmignore` ignores, plus the files always included; never the
 * files no tarball has.
 */
export function packFiles(all: readonly string[], options: { files?: readonly string[]; npmignore?: string } = {}): string[] {
  const include = (options.files ?? []).map((pattern) => globToRegExp(pattern));
  const rules = parseIgnore(options.npmignore ?? '');
  return all
    .map((path) => path.replace(/\\/g, '/').replace(/^\.\//, ''))
    .filter((path) => !NEVER.some((pattern) => pattern.test(path)))
    .filter((path) => {
      if (!path.includes('/') && ALWAYS.some((pattern) => pattern.test(path))) {
        return true;
      }
      const listed = include.length === 0 || include.some((pattern) => pattern.test(path));
      return listed && !isIgnored(path, rules);
    })
    .sort();
}
