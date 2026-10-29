/**
 * The outline of a TypeScript or JavaScript file: its exported declarations, with every function and method
 * body left out. What a specialist reads of a file it only uses, at a fraction of the file's size.
 *
 * Measured on `large-repo` (docs/EVALUATION-BENCHMARK.md): the selector took 27 to 30 of a repository's 46 to
 * 57 files in full, and on `069` it hit the 90,000-character ceiling 45 times. Most of those files were only
 * read, for a type or a signature.
 *
 * The scanner tracks brace depth outside strings, template literals and comments. It is not a parser: a
 * construct it misreads costs detail in the outline, never content in the repository, and a specialist that
 * must change the file asks for the whole of it.
 */

/** A file the outline applies to. */
export function outlinable(path: string): boolean {
  return /\.[cm]?[jt]sx?$/.test(path);
}

/**
 * The brace depth, and the parenthesis and bracket depth, at the start of each line, outside strings,
 * template literals and comments.
 */
function depths(source: string): { braces: number[]; parens: number[] } {
  const starts: number[] = [0];
  const parenStarts: number[] = [0];
  let depth = 0;
  let parens = 0;
  // What the scanner is inside: code, a string with its quote, a template literal, or a comment.
  let mode: 'code' | 'line' | 'block' | "'" | '"' | '`' = 'code';
  // Template literals nest through `${ … }`: the depth each open substitution returns to.
  const templates: number[] = [];
  // The last character read as code, and the identifier it ended, if any.
  let last = '';
  let word = '';
  for (let at = 0; at < source.length; at += 1) {
    const char = source[at];
    const next = source[at + 1];
    if (char === '\n') {
      if (mode === 'line') {
        mode = 'code';
      }
      starts.push(depth);
      parenStarts.push(parens);
      continue;
    }
    if (mode === 'line') {
      continue;
    }
    if (mode === 'block') {
      if (char === '*' && next === '/') {
        mode = 'code';
        at += 1;
      }
      continue;
    }
    if (mode === "'" || mode === '"') {
      if (char === '\\') {
        at += 1;
      } else if (char === mode) {
        mode = 'code';
      }
      continue;
    }
    if (mode === '`') {
      if (char === '\\') {
        at += 1;
      } else if (char === '`') {
        mode = 'code';
      } else if (char === '$' && next === '{') {
        templates.push(depth);
        depth += 1;
        mode = 'code';
        at += 1;
      }
      continue;
    }
    if (char === '/' && next === '/') {
      mode = 'line';
      at += 1;
    } else if (char === '/' && next === '*') {
      mode = 'block';
      at += 1;
    } else if (char === '/' && (REGEX_AFTER.includes(last) || REGEX_KEYWORDS.has(word))) {
      // A regular expression: skipped whole, so a quote or a brace inside it is never read as code. One
      // that runs to the end of the line was a division after all, and the line is read on.
      let inClass = false;
      let end = at + 1;
      for (; end < source.length && source[end] !== '\n'; end += 1) {
        const inside = source[end];
        if (inside === '\\') {
          end += 1;
        } else if (inClass) {
          inClass = inside !== ']';
        } else if (inside === '[') {
          inClass = true;
        } else if (inside === '/') {
          break;
        }
      }
      if (source[end] === '/') {
        at = end;
      }
      last = '/';
      word = '';
      continue;
    } else if (char === "'" || char === '"' || char === '`') {
      mode = char;
    } else if (char === '(' || char === '[') {
      parens += 1;
    } else if (char === ')' || char === ']') {
      parens = Math.max(0, parens - 1);
    } else if (char === '{') {
      depth += 1;
    } else if (char === '}') {
      depth = Math.max(0, depth - 1);
      if (templates.length > 0 && templates[templates.length - 1] === depth) {
        templates.pop();
        mode = '`';
      }
    }
    // What came last, for telling a regular expression from a division.
    if (/\s/.test(char ?? '')) {
      continue;
    }
    word = /[\w$]/.test(char ?? '') ? (/[\w$]/.test(last) ? word : '') + (char ?? '') : '';
    last = char ?? '';
  }
  return { braces: starts, parens: parenStarts };
}

/** After one of these, a `/` opens a regular expression; after anything else it divides. */
const REGEX_AFTER = ['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '<', '>', '~', '^'];
const REGEX_KEYWORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'yield', 'await']);

const EXPORT = /^export\s/;
const TYPE_DECLARATION = /^export\s+(?:declare\s+)?(?:default\s+)?(?:interface|type|enum|const\s+enum)\b/;
const CALLABLE = /^export\s+(?:declare\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class)\b/;
const MEMBER = /^(?:(?:public|protected|private|static|readonly|abstract|async|get|set|override|declare)\s+)*[#A-Za-z_$][\w$]*\??\s*[(<:=;]/;

/** The most lines one kept type declaration contributes; a longer one is cut with a marker. */
const MAX_TYPE_LINES = 60;

/**
 * The outline of a code file: each exported declaration, with the doc comment above it. Types, interfaces
 * and enums are kept whole (they are the contract); a function keeps its signature; a class keeps its
 * members' signatures; a variable keeps its first line. Nothing that is not exported is kept.
 */
export function outline(source: string): string {
  const lines = source.split('\n');
  const { braces, parens } = depths(source);
  const kept: string[] = [];
  // The doc comment just above the line being read, kept only when an export follows it.
  let doc: string[] = [];
  let inDoc = false;
  const at = (index: number): number => braces[index] ?? 0;
  // A line inside an open parenthesis or bracket continues the statement above it (a long signature).
  const continues = (index: number): boolean =>
    at(index) > 0 || (parens[index] ?? 0) > 0 || /^[)\]}|&.?:,]/.test((lines[index] ?? '').trim());
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const text = line.trim();
    if (at(index) !== 0) {
      continue;
    }
    if (inDoc) {
      doc.push(line);
      inDoc = !text.includes('*/');
      continue;
    }
    if (text.startsWith('/**')) {
      doc = [line];
      inDoc = !text.includes('*/');
      continue;
    }
    if (!EXPORT.test(text)) {
      if (text !== '') {
        doc = [];
      }
      continue;
    }
    kept.push(...doc);
    doc = [];
    // The statement's lines: up to the next line back at depth 0 that starts something new.
    let end = index;
    while (end + 1 < lines.length && continues(end + 1)) {
      end += 1;
    }
    if (TYPE_DECLARATION.test(text) || /^export\s+(?:\*|\{)/.test(text)) {
      const statement = lines.slice(index, end + 1);
      kept.push(...statement.slice(0, MAX_TYPE_LINES));
      if (statement.length > MAX_TYPE_LINES) {
        kept.push(`  // … ${String(statement.length - MAX_TYPE_LINES)} more lines not shown`);
      }
    } else if (CALLABLE.test(text)) {
      const isClass = /\bclass\b/.test(text.replace(/\(.*$/, ''));
      // The signature runs to the line that opens the body.
      let open = index;
      while (open < end && at(open + 1) === 0) {
        kept.push(lines[open] ?? '');
        open += 1;
      }
      kept.push(lines[open] ?? '');
      if (isClass) {
        for (let member = open + 1; member <= end; member += 1) {
          const memberText = (lines[member] ?? '').trim();
          if (at(member) === 1 && MEMBER.test(memberText) && !memberText.startsWith('//')) {
            const opensBody = at(member + 1) > 1;
            kept.push(`${lines[member] ?? ''}${opensBody ? ' … }' : ''}`);
          }
        }
        kept.push('}');
      } else if (end > open) {
        kept.push('  // … body not shown', '}');
      }
    } else {
      // A variable, or anything else exported: its first line says what it is.
      kept.push(end > index ? `${line} …` : line);
    }
    index = end;
  }
  return kept.join('\n');
}
