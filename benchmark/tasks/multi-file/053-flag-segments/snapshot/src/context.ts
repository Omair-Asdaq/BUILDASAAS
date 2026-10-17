export type AttributeValue = string | number | boolean;

/** Who is asking: the user's stable key, and what we know about them. */
export interface EvaluationContext {
  readonly key: string;
  readonly attributes?: Readonly<Record<string, AttributeValue>>;
}

/** An attribute's value; `key` is the user key. */
export function attributeOf(context: EvaluationContext, name: string): AttributeValue | undefined {
  return name === 'key' ? context.key : context.attributes?.[name];
}

/** The same text for the same key and attributes, whatever order the attributes came in. */
export function contextKey(context: EvaluationContext): string {
  const attributes = Object.entries(context.attributes ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return JSON.stringify([context.key, attributes]);
}
