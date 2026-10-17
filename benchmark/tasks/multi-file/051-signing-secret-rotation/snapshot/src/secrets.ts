import { toHex } from './sha256.js';

/** Where new signing secrets come from: random in production, a sequence in tests. */
export interface SecretSource {
  next(): string;
}

export const randomSecrets: SecretSource = {
  next: () => {
    const bytes = new Uint8Array(24);
    crypto.getRandomValues(bytes);
    return `whsec_${toHex([...bytes])}`;
  },
};

/** `whsec_test_1`, `whsec_test_2`, …: predictable secrets for tests. */
export class SequenceSecrets implements SecretSource {
  private count = 0;
  private readonly prefix: string;

  constructor(prefix = 'whsec_test_') {
    this.prefix = prefix;
  }

  next(): string {
    this.count += 1;
    return `${this.prefix}${String(this.count)}`;
  }
}

/** `whsec_…t_12`: enough to tell secrets apart on a dashboard, without showing one. */
export function maskSecret(secret: string): string {
  return secret.length <= 10 ? '…' : `${secret.slice(0, 6)}…${secret.slice(-4)}`;
}
