/** The content of attached files, by key. */
export class BlobStore {
  private readonly blobs = new Map<string, string>();
  private sequence = 0;

  /** Keeps `content` and returns the key it is kept under. */
  put(content: string): string {
    this.sequence += 1;
    const key = `blob-${String(this.sequence)}`;
    this.blobs.set(key, content);
    return key;
  }

  get(key: string): string | null {
    return this.blobs.get(key) ?? null;
  }

  has(key: string): boolean {
    return this.blobs.has(key);
  }

  delete(key: string): boolean {
    return this.blobs.delete(key);
  }

  /** How many blobs are kept. */
  count(): number {
    return this.blobs.size;
  }
}
