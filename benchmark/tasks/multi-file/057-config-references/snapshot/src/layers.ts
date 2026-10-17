export type LayerKind = 'default' | 'file' | 'env' | 'override';

export interface Origin {
  readonly kind: LayerKind;
  /** `app.conf:3`, `APP_DATABASE__HOST`, `default` or `override`. */
  readonly where: string;
}

export interface LayeredValue {
  /** The text as written. */
  readonly raw: string;
  readonly origin: Origin;
}

/** Values by key, a later layer's value replacing an earlier one's. */
export class Layers {
  private readonly values = new Map<string, LayeredValue>();
  private readonly replacedBy = new Map<string, Origin[]>();

  set(key: string, raw: string, origin: Origin): void {
    const previous = this.values.get(key);
    if (previous !== undefined) {
      this.replacedBy.set(key, [...(this.replacedBy.get(key) ?? []), previous.origin]);
    }
    this.values.set(key, { raw, origin });
  }

  get(key: string): LayeredValue | undefined {
    return this.values.get(key);
  }

  /** The keys with a value, sorted. */
  keys(): string[] {
    return [...this.values.keys()].sort();
  }

  /** The origins of the values the winning one replaced, oldest first. */
  replaced(key: string): Origin[] {
    return [...(this.replacedBy.get(key) ?? [])];
  }
}
