import type { Requirement, RequirementConflict } from './types.js';

/**
 * Two requirements conflict if they state the same intent with different priorities — the
 * PRD gate requires these be adjudicated, not hidden (ROADMAP Gate 3).
 */
export function detectConflicts(requirements: readonly Requirement[]): RequirementConflict[] {
  const groups = new Map<string, Requirement[]>();
  for (const requirement of requirements) {
    const key = requirement.statement.trim().toLowerCase();
    const group = groups.get(key);
    if (group === undefined) {
      groups.set(key, [requirement]);
    } else {
      group.push(requirement);
    }
  }

  const conflicts: RequirementConflict[] = [];
  for (const [statement, group] of groups) {
    if (group.length > 1 && new Set(group.map((requirement) => requirement.priority)).size > 1) {
      conflicts.push({
        requirementIds: group.map((requirement) => requirement.id),
        reason: `same statement with conflicting priorities: "${statement}"`,
      });
    }
  }
  return conflicts;
}
