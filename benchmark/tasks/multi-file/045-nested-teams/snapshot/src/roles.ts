export const ROLES = ['viewer', 'commenter', 'editor', 'owner'] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = ['read', 'comment', 'write', 'share', 'delete'] as const;
export type Action = (typeof ACTIONS)[number];

/** The lowest role that allows each action; every higher role allows it too. */
const REQUIRED: Record<Action, Role> = {
  read: 'viewer',
  comment: 'commenter',
  write: 'editor',
  share: 'owner',
  delete: 'owner',
};

export function isRole(value: string): value is Role {
  return (ROLES as readonly string[]).includes(value);
}

export function isAction(value: string): value is Action {
  return (ACTIONS as readonly string[]).includes(value);
}

export function rank(role: Role): number {
  return ROLES.indexOf(role);
}

export function atLeast(role: Role, minimum: Role): boolean {
  return rank(role) >= rank(minimum);
}

export function roleAllows(role: Role, action: Action): boolean {
  return atLeast(role, REQUIRED[action]);
}

export function requiredRole(action: Action): Role {
  return REQUIRED[action];
}

/** Every action a role allows, in the order `ACTIONS` lists them. */
export function actionsOf(role: Role): Action[] {
  return ACTIONS.filter((action) => roleAllows(role, action));
}
