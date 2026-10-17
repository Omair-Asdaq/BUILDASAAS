import type { Authorizer } from '../engine/authorizer.js';

/** For reports: which of the users may do each action on each resource. `true` where allowed. */
export function accessMatrix(
  authorizer: Authorizer,
  users: readonly string[],
  resources: readonly string[],
  actions: readonly string[],
): Record<string, Record<string, Record<string, boolean>>> {
  const out: Record<string, Record<string, Record<string, boolean>>> = {};
  for (const user of users) {
    const row: Record<string, Record<string, boolean>> = {};
    for (const resource of resources) {
      const cell: Record<string, boolean> = {};
      for (const action of actions) {
        cell[action] = authorizer.check(user, action, resource).allowed;
      }
      row[resource] = cell;
    }
    out[user] = row;
  }
  return out;
}

/** The matrix as CSV: `user,resource,<action>...` rows, `Y` and `N`. */
export function matrixCsv(matrix: ReturnType<typeof accessMatrix>, actions: readonly string[]): string {
  const lines = [['user', 'resource', ...actions].join(',')];
  for (const [user, row] of Object.entries(matrix)) {
    for (const [resource, cell] of Object.entries(row)) {
      lines.push([user, resource, ...actions.map((action) => (cell[action] ? 'Y' : 'N'))].join(','));
    }
  }
  return lines.join('\n');
}
