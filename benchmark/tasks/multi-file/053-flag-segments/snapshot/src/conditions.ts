import { attributeOf, type EvaluationContext } from './context.js';
import { FlagError } from './errors.js';

export type Operator = 'eq' | 'neq' | 'in' | 'not_in' | 'gt' | 'lt' | 'contains' | 'ends_with';

export interface Condition {
  readonly attribute: string;
  readonly op: Operator;
  readonly value: string | number | boolean | readonly (string | number)[];
}

export const OPERATORS: readonly Operator[] = ['eq', 'neq', 'in', 'not_in', 'gt', 'lt', 'contains', 'ends_with'];

const ATTRIBUTE = /^[a-zA-Z][a-zA-Z0-9_]*$/;

export function validateCondition(condition: Condition): void {
  const { attribute, op, value } = condition;
  const invalid = (why: string): FlagError => new FlagError('invalid_rule', `a condition on '${attribute}' ${why}`);
  if (!ATTRIBUTE.test(attribute)) {
    throw invalid('needs an attribute name like plan');
  }
  if (!OPERATORS.includes(op)) {
    throw invalid(`has no operator '${String(op)}'`);
  }
  const isList = Array.isArray(value);
  if ((op === 'in' || op === 'not_in') !== isList) {
    throw invalid(isList ? `uses '${op}' with a list` : `uses '${op}' without a list`);
  }
  if ((op === 'gt' || op === 'lt') && typeof value !== 'number') {
    throw invalid(`compares with '${op}' against something that is not a number`);
  }
  if ((op === 'contains' || op === 'ends_with') && typeof value !== 'string') {
    throw invalid(`uses '${op}' with something that is not text`);
  }
}

/** Whether a context meets a condition. A missing attribute meets only `neq` and `not_in`. */
export function matches(condition: Condition, context: EvaluationContext): boolean {
  const actual = attributeOf(context, condition.attribute);
  const { value } = condition;
  switch (condition.op) {
    case 'eq':
      return actual === value;
    case 'neq':
      return actual !== value;
    case 'in':
      return actual !== undefined && (value as readonly unknown[]).includes(actual);
    case 'not_in':
      return actual === undefined || !(value as readonly unknown[]).includes(actual);
    case 'gt':
      return typeof actual === 'number' && actual > (value as number);
    case 'lt':
      return typeof actual === 'number' && actual < (value as number);
    case 'contains':
      return typeof actual === 'string' && actual.includes(value as string);
    case 'ends_with':
      return typeof actual === 'string' && actual.endsWith(value as string);
    default: {
      const unknown: never = condition.op;
      throw new Error(`no operator ${String(unknown)}`);
    }
  }
}

/** `plan in [pro, enterprise]`. */
export function describeCondition(condition: Condition): string {
  const { value } = condition;
  return `${condition.attribute} ${condition.op} ${typeof value === 'object' ? `[${value.join(', ')}]` : String(value)}`;
}
