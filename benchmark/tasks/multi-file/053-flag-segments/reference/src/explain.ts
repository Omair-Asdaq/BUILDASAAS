import { describeCondition } from './conditions.js';
import type { Evaluation, Reason } from './evaluate.js';
import type { Environment, Flag } from './flags.js';

function bucketText(reason: Reason): string {
  return reason.bucket === undefined ? '' : `, bucket ${String(reason.bucket)}`;
}

/** `on: rule eu-pilot matched (in segment pilot; version gt 3)`, and so on for every reason. */
export function explain(evaluation: Evaluation, flag: Flag, environment: Environment): string {
  const { reason, variation } = evaluation;
  switch (reason.kind) {
    case 'off':
      return `${variation}: the flag is off in ${environment}`;
    case 'target':
      return `${variation}: the user is targeted`;
    case 'rule': {
      const rule = flag.environments[environment].rules.find((candidate) => candidate.id === reason.ruleId);
      const why = [
        ...(rule?.segments ?? []).map((key) => `in segment ${key}`),
        ...(rule?.conditions ?? []).map(describeCondition),
      ].join('; ');
      return `${variation}: rule ${String(reason.ruleId)} matched (${why})${bucketText(reason)}`;
    }
    case 'fallthrough':
      return `${variation}: no rule matched${bucketText(reason)}`;
    default: {
      const unknown: never = reason.kind;
      throw new Error(`no explanation for ${String(unknown)}`);
    }
  }
}
