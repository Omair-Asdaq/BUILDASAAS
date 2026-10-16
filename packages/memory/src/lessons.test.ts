import { describe, expect, it } from 'vitest';

import { InMemoryKnowledgeStore } from './knowledge-store.js';
import { MemoryGovernor } from './governor.js';
import { lessonItem, relevanceOf } from './lessons.js';

const at = '2026-10-17T00:00:00.000Z';

describe('validated lessons', () => {
  it('become global, independently reproduced knowledge that any project can read', async () => {
    const store = new InMemoryKnowledgeStore();
    const item = lessonItem({
      id: 'lesson-1',
      statement:
        'Edit the existing TypeScript module in place; never add a parallel .js copy of it.',
      topic: 'module format',
      source: 'benchmark-training:dev',
      validatedAt: at,
      evidence: ['005a flipped from failed to passed with this lesson'],
    });
    await store.saveItem(item);
    const memory = new MemoryGovernor({ store, now: () => Date.parse(at) });

    const context = await memory.retrieve({ task: 'fix the TypeScript module', role: 'coding' });

    expect(item).toMatchObject({ layer: 'global', status: 'global_knowledge', scope: 'reusable' });
    expect(item.tags).toContain('lesson');
    expect(context.items.map((entry) => entry.item.id)).toEqual(['lesson-1']);
  });

  it('rank by what the task is about within a tier', async () => {
    const store = new InMemoryKnowledgeStore();
    const make = (id: string, statement: string, topic: string) =>
      lessonItem({ id, statement, topic, source: 'benchmark-training:dev', validatedAt: at });
    await store.saveItem(
      make('deploy', 'Probe health before reporting a deployment as done.', 'deployment'),
    );
    await store.saveItem(
      make('module', 'Keep the module format of the existing TypeScript files.', 'module format'),
    );
    const memory = new MemoryGovernor({ store, now: () => Date.parse(at) });

    const context = await memory.retrieve({
      task: 'Change the TypeScript module rows.ts',
      role: 'coding',
    });

    expect(context.items.map((entry) => entry.item.id)).toEqual(['module', 'deploy']);
  });
});

describe('relevance', () => {
  it('is the share of an item’s content words the task also uses', () => {
    const item = { statement: 'Keep the module format', topic: 'module', tags: [] };
    expect(relevanceOf('keep the module format', item)).toBe(1);
    expect(relevanceOf('rewrite the module format', item)).toBeCloseTo(2 / 3);
    expect(relevanceOf('deploy to staging', item)).toBe(0);
  });
});
