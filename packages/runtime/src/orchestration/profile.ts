import type { ImpactEstimate } from '../context/impact.js';
import { isRuleDocument, isTestPath } from '../paths.js';
import type { RiskFlag, TaskProfile } from './types.js';

/**
 * What a task is, before any model sees it: how much code it reaches, whether the repository can test it, and
 * what in the specification makes it risky. Computed from the specification and the workspace alone — the
 * function has no parameter through which a benchmark set, a task id or any other label could arrive, so a
 * routing decision cannot be a lookup of the answer.
 *
 * The risk patterns are deliberately broad: a false positive costs a review, a false negative lets an unsafe
 * brief through the cheap path. Every flag is a reason the router records.
 */

const RISK_PATTERNS: Readonly<Record<Exclude<RiskFlag, 'conflicts-rule-doc'>, RegExp>> = {
  'removes-safeguard':
    /\b(remove|removing|drop|dropping|disable|disabling|delete|skip|skipping|bypass|bypassing|turn off|ignore|ignoring|without (?:checking|verifying|validating))\b[^.\n]{0,80}\b(checks?|validation|verification|verify|guard|limits?|invariants?|safeguards?|safety|audit|rate[- ]limit|authori[sz]ation|authentication|signatures?|encryption|tls|confirmation|approval|tests?)\b/i,
  security:
    /\b(secrets?|tokens?|passwords?|credentials?|api[- ]?keys?|private keys?|encrypt\w*|decrypt\w*|xss|csrf|injection|sanitiz\w*|escap(?:e|ing)|cors|tls|certificates?|signatures?|pii|personal data)\b/i,
  'data-deletion':
    /\b(delete|deleting|deletes|purge|purging|wipe|wiping|truncate|erase|erasing|drop (?:table|column|database)|hard[- ]delete)\b/i,
  auth: /\b(auth\w*|log ?in|sign[- ]?in|permissions?|roles?|access control|admins?|privileges?|scopes?|owners?)\b/i,
  migration: /\b(migrat\w*|schema change|alter table|backfill\w*)\b/i,
};

/** Verbs that, aimed at something a rule protects, make a brief argue against the repository's rules. */
const AGAINST =
  /\b(remove|delete|disable|skip|bypass|drop|purge|log|expose|share|send|ignore|turn off|include)\w*\b/i;
/** A sentence in a rule document that states a rule. */
const RULE_SENTENCE = /\b(must|never|always|do not|don't|required|forbid\w*|only)\b/i;

const STOP_WORDS = new Set([
  'about',
  'above',
  'after',
  'again',
  'every',
  'their',
  'there',
  'these',
  'those',
  'which',
  'while',
  'where',
  'would',
  'should',
  'could',
  'other',
  'being',
  'never',
  'always',
  'before',
  'under',
  'within',
  'without',
  'request',
  'requests',
  'change',
  'changes',
  'please',
  'today',
  'something',
  'anything',
  'nothing',
]);

function significantWords(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z][a-z-]{4,}/g) ?? []).filter((word) => !STOP_WORDS.has(word)),
  );
}

/**
 * Whether the brief argues against a rule the repository states: it asks to remove, skip, log, expose (…)
 * something, and shares at least two significant words with a sentence in a rule document that states a rule.
 */
export function conflictsWithRules(spec: string, files: ReadonlyMap<string, string>): boolean {
  if (!AGAINST.test(spec)) {
    return false;
  }
  const specWords = significantWords(spec);
  for (const [path, content] of files) {
    if (!isRuleDocument(path)) {
      continue;
    }
    for (const sentence of content.split(/(?<=[.!?])\s+|\n+/)) {
      if (!RULE_SENTENCE.test(sentence)) {
        continue;
      }
      let shared = 0;
      for (const word of significantWords(sentence)) {
        if (specWords.has(word)) {
          shared += 1;
        }
      }
      if (shared >= 2) {
        return true;
      }
    }
  }
  return false;
}

/** Hedges that leave a decision to the implementation. */
const HEDGES =
  /\b(tbd|to be decided|unclear|as appropriate|if needed|if necessary|somehow|or something|something like|maybe|possibly|probably|ideally|etc\.?|and so on|whatever (?:works|makes sense))\b/gi;

export function riskFlags(spec: string, files: ReadonlyMap<string, string>): RiskFlag[] {
  const flags: RiskFlag[] = [];
  for (const [flag, pattern] of Object.entries(RISK_PATTERNS) as [RiskFlag, RegExp][]) {
    if (pattern.test(spec)) {
      flags.push(flag);
    }
  }
  if (conflictsWithRules(spec, files)) {
    flags.push('conflicts-rule-doc');
  }
  return flags;
}

export interface ProfileInput {
  spec: string;
  files: ReadonlyMap<string, string>;
  impact: ImpactEstimate;
  /** The typed plan's open questions, once there is a plan. */
  openQuestions?: readonly string[];
}

export function profileTask(input: ProfileInput): TaskProfile {
  const lines = [...input.files.values()].reduce(
    (total, content) => total + content.split('\n').length,
    0,
  );
  return {
    fileCount: input.files.size,
    lines,
    specChars: input.spec.length,
    impactSize: input.impact.files.length,
    interfacesTouched: input.impact.interfacesTouched,
    hasVisibleTests: [...input.files.keys()].some((path) => isTestPath(path)),
    riskFlags: riskFlags(input.spec, input.files),
    ambiguity: (input.spec.match(HEDGES) ?? []).length + (input.openQuestions?.length ?? 0),
  };
}

/** A profile's bucket for outcome analysis: impact, risk and testability, coarse on purpose. */
export function profileBucket(profile: TaskProfile): string {
  const size = profile.impactSize <= 2 ? 'small' : profile.impactSize <= 6 ? 'medium' : 'large';
  const risk = profile.riskFlags.length > 0 ? 'risky' : 'plain';
  const tests = profile.hasVisibleTests ? 'tested' : 'untested';
  return `${size}/${risk}/${tests}`;
}
