/** How often each page was read. Shown beside a page, not part of it. */
export class ViewCounter {
  private readonly counts = new Map<string, number>();

  record(pageId: string): number {
    const count = (this.counts.get(pageId) ?? 0) + 1;
    this.counts.set(pageId, count);
    return count;
  }

  count(pageId: string): number {
    return this.counts.get(pageId) ?? 0;
  }

  forget(pageId: string): void {
    this.counts.delete(pageId);
  }
}
