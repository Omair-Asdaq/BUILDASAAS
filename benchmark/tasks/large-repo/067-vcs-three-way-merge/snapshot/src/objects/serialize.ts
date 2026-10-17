import { GitError } from '../errors.js';
import type { Commit, GitObject, Signature, Tree, TreeEntry } from './types.js';

export function formatSignature(signature: Signature): string {
  return `${signature.name} <${signature.email}> ${signature.time} ${signature.zone}`;
}

export function parseSignature(text: string): Signature {
  const match = /^(.*) <([^>]*)> (\d+) ([+-]\d{4})$/.exec(text);
  if (match === null) {
    throw new GitError('invalid_args', `'${text}' is not a signature`);
  }
  return { name: match[1] as string, email: match[2] as string, time: Number(match[3]), zone: match[4] as string };
}

/** The canonical text of an object, the text its id is the hash of. */
export function formatObject(object: GitObject): string {
  switch (object.type) {
    case 'blob':
      return `blob\n${object.content}`;
    case 'tree':
      return `tree\n${object.entries.map((entry) => `${entry.mode} ${entry.id}\t${entry.name}\n`).join('')}`;
    case 'commit':
      return [
        'commit',
        `tree ${object.tree}`,
        ...object.parents.map((parent) => `parent ${parent}`),
        `author ${formatSignature(object.author)}`,
        `committer ${formatSignature(object.committer)}`,
        '',
        object.message,
      ].join('\n');
  }
}

export function parseObject(text: string): GitObject {
  const newline = text.indexOf('\n');
  const kind = newline < 0 ? text : text.slice(0, newline);
  const body = newline < 0 ? '' : text.slice(newline + 1);
  if (kind === 'blob') {
    return { type: 'blob', content: body };
  }
  if (kind === 'tree') {
    const entries: TreeEntry[] = body
      .split('\n')
      .filter((line) => line !== '')
      .map((line) => {
        const match = /^(100644|100755|040000) ([0-9a-f]{40})\t(.+)$/.exec(line);
        if (match === null) {
          throw new GitError('invalid_args', `'${line}' is not a tree entry`);
        }
        return { mode: match[1] as TreeEntry['mode'], id: match[2] as string, name: match[3] as string };
      });
    return { type: 'tree', entries } satisfies Tree;
  }
  if (kind === 'commit') {
    const blank = body.indexOf('\n\n');
    const header = (blank < 0 ? body : body.slice(0, blank)).split('\n');
    const message = blank < 0 ? '' : body.slice(blank + 2);
    let tree = '';
    const parents: string[] = [];
    let author: Signature | null = null;
    let committer: Signature | null = null;
    for (const line of header) {
      const space = line.indexOf(' ');
      const key = line.slice(0, space);
      const value = line.slice(space + 1);
      if (key === 'tree') {
        tree = value;
      } else if (key === 'parent') {
        parents.push(value);
      } else if (key === 'author') {
        author = parseSignature(value);
      } else if (key === 'committer') {
        committer = parseSignature(value);
      }
    }
    if (tree === '' || author === null || committer === null) {
      throw new GitError('invalid_args', 'a commit needs a tree, an author and a committer');
    }
    return { type: 'commit', tree, parents, author, committer, message } satisfies Commit;
  }
  throw new GitError('invalid_args', `unknown object kind '${kind}'`);
}
