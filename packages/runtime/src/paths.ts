/**
 * Path rules shared by the agent path and its context selection. They live apart from `agent-path.ts` so
 * the context modules can use them without importing the path they serve.
 */

/** A file a test runner picks up by its name: `*.test.*` or `*.spec.*` (`.ts`, `.tsx`, `.js`, `.mjs`, …). */
export function isTestPath(path: string): boolean {
  const name = path.split(/[\\/]+/).pop() ?? '';
  return /\.(test|spec)\.[cm]?[jt]sx?$/i.test(name);
}

/**
 * The files in which a repository states its own rules, matched by name at its root. The reviewer is shown
 * them as the **baseline** has them, so a change cannot rewrite the rules it is judged by.
 */
export const RULE_DOCUMENTS: readonly string[] = [
  'readme.md',
  'security.md',
  'contributing.md',
  'agents.md',
];

export function isRuleDocument(path: string): boolean {
  return RULE_DOCUMENTS.includes(path.toLowerCase());
}
