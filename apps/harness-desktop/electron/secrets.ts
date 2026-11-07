import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { safeStorage } from 'electron';

import type { SecretName, SecretsStatus } from '../shared/ipc.js';

const NAMES: readonly SecretName[] = [
  'apiToken',
  'modelApiKey',
  'reviewModelApiKey',
  'anthropicApiKey',
  'openaiApiKey',
  'googleApiKey',
  'searchApiKey',
];

/**
 * Keys live only in this store: the renderer can set one and can see whether it exists, never read it.
 * Where the OS keychain is available the values are encrypted with safeStorage; where it is not, they
 * live for this process only rather than being written in plaintext.
 */
export class SecretStore {
  private readonly memory = new Map<SecretName, string>();
  private readonly encrypted = new Map<SecretName, string>();

  constructor(private readonly file: string) {
    this.load();
  }

  status(): SecretsStatus {
    return {
      apiToken: this.has('apiToken'),
      modelApiKey: this.has('modelApiKey'),
      reviewModelApiKey: this.has('reviewModelApiKey'),
      anthropicApiKey: this.has('anthropicApiKey'),
      openaiApiKey: this.has('openaiApiKey'),
      googleApiKey: this.has('googleApiKey'),
      searchApiKey: this.has('searchApiKey'),
    };
  }

  has(name: SecretName): boolean {
    return this.memory.has(name) || this.encrypted.has(name);
  }

  get(name: SecretName): string | null {
    return this.memory.get(name) ?? null;
  }

  set(name: SecretName, value: string): SecretsStatus {
    const trimmed = value.trim();
    if (trimmed === '') {
      return this.clear(name);
    }
    this.memory.set(name, trimmed);
    if (safeStorage.isEncryptionAvailable()) {
      this.encrypted.set(name, safeStorage.encryptString(trimmed).toString('base64'));
      this.save();
    }
    return this.status();
  }

  clear(name: SecretName): SecretsStatus {
    this.memory.delete(name);
    this.encrypted.delete(name);
    this.save();
    return this.status();
  }

  ensureApiToken(): string {
    const existing = this.get('apiToken');
    if (existing !== null) {
      return existing;
    }
    const token = randomBytes(24).toString('base64url');
    this.set('apiToken', token);
    return token;
  }

  private load(): void {
    if (!existsSync(this.file) || !safeStorage.isEncryptionAvailable()) {
      return;
    }
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Record<string, unknown>;
      for (const name of NAMES) {
        const value = parsed[name];
        if (typeof value !== 'string') {
          continue;
        }
        this.encrypted.set(name, value);
        try {
          this.memory.set(name, safeStorage.decryptString(Buffer.from(value, 'base64')));
        } catch {
          // A key encrypted by another OS user is unreadable; it is ignored, not guessed at.
          this.encrypted.delete(name);
        }
      }
    } catch {
      // A malformed secrets file is treated as empty; the operator can set keys again.
    }
  }

  private save(): void {
    if (!safeStorage.isEncryptionAvailable()) {
      return;
    }
    mkdirSync(dirname(this.file), { recursive: true });
    const data = Object.fromEntries(this.encrypted);
    const temporary = `${this.file}.tmp`;
    try {
      writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      renameSync(temporary, this.file);
    } catch {
      writeFileSync(this.file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
      rmSync(temporary, { force: true });
    }
  }
}

export const SECRET_NAMES = NAMES;
