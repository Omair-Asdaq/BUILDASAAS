/** Remembers the line each email was first seen on, so a later row with the same email is a duplicate. */
export class SeenEmails {
  private readonly first = new Map<string, number>();

  /** The line the email was first seen on, or `null` the first time (when this line is remembered). */
  check(email: string, line: number): number | null {
    const earlier = this.first.get(email);
    if (earlier !== undefined) {
      return earlier;
    }
    this.first.set(email, line);
    return null;
  }

  get size(): number {
    return this.first.size;
  }
}
