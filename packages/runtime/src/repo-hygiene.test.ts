import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Guards the repository itself: the real key lives in .env and must never be committable. */
describe('repository hygiene', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const ignore = readFileSync(join(repoRoot, '.gitignore'), 'utf8');

  it('ignores secret-bearing files', () => {
    for (const pattern of ['.env', '*.pem', '*.key', '*.p12', 'API_KEY*', '*.local']) {
      expect(ignore, `missing ignore pattern: ${pattern}`).toContain(pattern);
    }
  });

  it('keeps .env.example committable', () => {
    expect(ignore).toContain('!.env.example');
  });
});
