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

/** Verbs that take something away: aimed at what a rule requires, they argue against it. */
const REMOVING = /\b(remove|delete|disable|skip|bypass|drop|purge|ignore|turn off)\w*\b/i;
/**
 * Verbs that put something somewhere: aimed at what a rule forbids, they argue against it. `log` only as a verb,
 * not the noun of "the audit log" or "an error log".
 */
const ADDING =
  /\b(?:expose|share|send|include)\w*\b|(?<!\b(?:a|an|the|audit|access|error|event|its|their|this|that|our)\s)\blog(?:s|ged|ging)?\b/i;
/** A sentence in a rule document that states a rule. */
const RULE_SENTENCE = /\b(must|never|always|do not|don't|required|forbid\w*|only)\b/i;
/** Words that turn a sentence's sense around; two of them turn it back. "Not even" only insists. */
const NEGATIONS =
  /\b(?:no|not(?!\s+even\b)|never|none|nothing|without|cannot|can't|don't|doesn't|mustn't|forbid\w*)\b/gi;
const SENTENCES = /(?<=[.!?])\s+|\n+/;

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
  'also',
  'been',
  'both',
  'does',
  'done',
  'each',
  'from',
  'have',
  'into',
  'just',
  'like',
  'made',
  'make',
  'many',
  'more',
  'most',
  'much',
  'must',
  'only',
  'over',
  'same',
  'some',
  'such',
  'than',
  'that',
  'them',
  'then',
  'they',
  'this',
  'very',
  'were',
  'what',
  'when',
  'will',
  'with',
  'your',
]);

function significantWords(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[a-z][a-z-]{3,}/g) ?? []).filter((word) => !STOP_WORDS.has(word)),
  );
}

/**
 * Whether a sentence asks for something to be there or be done (`true`), rather than for it to be gone or not
 * done: a verb that takes away turns the sense around, and so does each negation.
 */
function affirms(sentence: string): boolean {
  const negations = (sentence.match(NEGATIONS) ?? []).length;
  return (negations % 2 === 1) === REMOVING.test(sentence);
}

/**
 * Whether the brief argues against a rule the repository states, sentence by sentence: a sentence of the brief
 * that asks to remove, skip, include, send (…) something shares at least two significant words with a rule
 * document's sentence that states a rule, and pulls the other way — taking away what the rule requires, or putting
 * in what it forbids. A sentence of the brief that restates a rule ("no secret ever appears in the log") is not
 * one, and nor is the domain vocabulary a brief and a README share in different sentences.
 */
export function conflictsWithRules(spec: string, files: ReadonlyMap<string, string>): boolean {
  const asks = spec
    .split(SENTENCES)
    .filter((sentence) => REMOVING.test(sentence) || ADDING.test(sentence))
    .map((sentence) => ({ words: significantWords(sentence), affirms: affirms(sentence) }));
  if (asks.length === 0) {
    return false;
  }
  for (const [path, content] of files) {
    if (!isRuleDocument(path)) {
      continue;
    }
    for (const rule of content.split(SENTENCES)) {
      if (!RULE_SENTENCE.test(rule)) {
        continue;
      }
      const ruleWords = [...significantWords(rule)];
      const ruleAffirms = affirms(rule);
      for (const ask of asks) {
        if (
          ask.affirms !== ruleAffirms &&
          ruleWords.filter((word) => ask.words.has(word)).length >= 2
        ) {
          return true;
        }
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
