import type { Directory } from './principals.js';

/** The groups as an indented outline: each group, then its members (groups expanded, users listed). */
export function groupOutline(directory: Directory): string {
  const lines: string[] = [];
  const nested = new Set(directory.groups().flatMap((group) => group.members.filter((member) => member.kind === 'group').map((member) => member.id)));
  const visit = (id: string, depth: number) => {
    const group = directory.group(id);
    lines.push(`${'  '.repeat(depth)}${group.id}${group.name === group.id ? '' : ` (${group.name})`}`);
    for (const member of group.members) {
      if (member.kind === 'group') {
        visit(member.id, depth + 1);
      } else {
        lines.push(`${'  '.repeat(depth + 1)}- ${member.id}`);
      }
    }
  };
  for (const group of directory.groups()) {
    if (!nested.has(group.id)) {
      visit(group.id, 0);
    }
  }
  return lines.join('\n');
}

/** The groups that directly hold a subject, sorted. */
export function parentsOf(directory: Directory, kind: 'user' | 'group', id: string): string[] {
  return directory
    .groups()
    .filter((group) => group.members.some((member) => member.kind === kind && member.id === id))
    .map((group) => group.id);
}
