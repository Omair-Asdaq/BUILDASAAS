import type { Config } from './config.js';

export interface Change {
  readonly key: string;
  readonly kind: 'added' | 'removed' | 'changed';
  /** Left out for a secret. */
  readonly before?: string;
  /** Left out for a secret. */
  readonly after?: string;
}

/** What changed between two configs, key by key, sorted, comparing the text with references replaced. */
export function diffConfigs(before: Config, after: Config): Change[] {
  const beforeKeys = before.keys();
  const afterKeys = after.keys();
  const changes: Change[] = [];
  for (const key of [...new Set([...beforeKeys, ...afterKeys])].sort()) {
    const was = beforeKeys.includes(key) ? before.text(key) : undefined;
    const now = afterKeys.includes(key) ? after.text(key) : undefined;
    if (was === now) {
      continue;
    }
    const secret = (was !== undefined && before.isSecret(key)) || (now !== undefined && after.isSecret(key));
    if (was === undefined) {
      changes.push(secret ? { key, kind: 'added' } : { key, kind: 'added', after: now });
    } else if (now === undefined) {
      changes.push(secret ? { key, kind: 'removed' } : { key, kind: 'removed', before: was });
    } else {
      changes.push(secret ? { key, kind: 'changed' } : { key, kind: 'changed', before: was, after: now });
    }
  }
  return changes;
}

/** `+ key = value`, `- key`, `~ key: before -> after`; a secret only as `~ key (secret)` and the like. */
export function describeChanges(changes: readonly Change[]): string[] {
  return changes.map((change) => {
    switch (change.kind) {
      case 'added':
        return change.after === undefined ? `+ ${change.key} (secret)` : `+ ${change.key} = ${change.after}`;
      case 'removed':
        return `- ${change.key}`;
      case 'changed':
        return change.before === undefined
          ? `~ ${change.key} (secret)`
          : `~ ${change.key}: ${change.before} -> ${change.after ?? ''}`;
    }
  });
}
