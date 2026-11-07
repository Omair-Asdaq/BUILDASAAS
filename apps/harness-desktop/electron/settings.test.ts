import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { SettingsStore } from './settings.js';

const roots: string[] = [];

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'harness-studio-settings-'));
  roots.push(dir);
  return join(dir, 'settings.json');
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('settings store', () => {
  it('starts from defaults and persists a merged patch', () => {
    const file = tempFile();
    const store = new SettingsStore(file);
    expect(store.get().theme).toBe('system');
    expect(store.get().repoRoot).toBeNull();

    store.update({ repoRoot: 'C:/repo', theme: 'dark', reduceMotion: true });
    const readBack = new SettingsStore(file).get();
    expect(readBack.repoRoot).toBe('C:/repo');
    expect(readBack.theme).toBe('dark');
    expect(readBack.reduceMotion).toBe(true);
    expect(readBack.onboardingDone).toBe(false);
    expect(readFileSync(file, 'utf8')).toContain('"theme": "dark"');
  });

  it('treats an empty string as an unset path and refuses an unknown theme', () => {
    const file = tempFile();
    const store = new SettingsStore(file);
    store.update({ repoRoot: '  ', theme: 'neon' as 'dark' });
    expect(store.get().repoRoot).toBeNull();
    expect(store.get().theme).toBe('system');
  });

  it('falls back to defaults when the file is malformed', () => {
    const file = tempFile();
    writeFileSync(file, '{ not json', 'utf8');
    const store = new SettingsStore(file);
    expect(store.get().repoRoot).toBeNull();
    expect(store.get().theme).toBe('system');
  });
});
