export { AuditLog, explain, type AuditEntry } from './audit.js';
export { AccessError, type AccessErrorCode } from './errors.js';
export { GrantStore, principalKey, type Grant, type Principal } from './grants.js';
export { accessList, decide, effectiveRole, type AccessRow, type Decision, type Via } from './policy.js';
export { ResourceTree, type Resource, type ResourceKind } from './resources.js';
export { ACTIONS, ROLES, actionsOf, roleAllows, type Action, type Role } from './roles.js';
export { AccessService, type AccessServiceOptions } from './service.js';
export { TeamDirectory, type Team } from './teams.js';
export { UserDirectory, type User } from './users.js';
