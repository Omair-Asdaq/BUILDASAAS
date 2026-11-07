import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ReferenceEntry } from '../shared/ipc.js';

const MAX_BODY = 8_000;

function clip(text: string): string {
  const trimmed = text.trim();
  return trimmed.length > MAX_BODY ? `${trimmed.slice(0, MAX_BODY)}…` : trimmed;
}

function endpointEntries(repoRoot: string): ReferenceEntry[] {
  const path = join(repoRoot, 'docs', 'API.md');
  if (!existsSync(path)) {
    return [];
  }
  const text = readFileSync(path, 'utf8');
  const entries: ReferenceEntry[] = [];
  for (const line of text.split('\n')) {
    const match = /^\|\s*`([^`]+)`\s*\|\s*(.*?)\s*\|\s*$/.exec(line);
    if (match === null) {
      continue;
    }
    const route = match[1]?.trim() ?? '';
    const body = match[2]?.trim() ?? '';
    if (route === '' || route === 'Route') {
      continue;
    }
    entries.push({
      id: `endpoint:${route}`,
      kind: 'endpoint',
      title: route,
      body,
      citation: `docs/API.md — ${route}`,
      tags: ['api', 'endpoint', ...route.toLowerCase().split(/[\s/]+/).filter(Boolean)],
    });
  }
  return entries;
}

function decisionEntries(repoRoot: string): ReferenceEntry[] {
  const directory = join(repoRoot, 'docs', 'adr');
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => {
      const text = readFileSync(join(directory, name), 'utf8');
      const heading = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? name;
      return {
        id: `decision:${name}`,
        kind: 'decision' as const,
        title: heading,
        body: clip(text),
        citation: `docs/adr/${name}`,
        tags: ['decision', 'adr', ...name.replace(/\.md$/, '').split('-')],
      };
    });
}

export function buildReference(repoRoot: string): ReferenceEntry[] {
  return [...endpointEntries(repoRoot), ...decisionEntries(repoRoot)];
}
