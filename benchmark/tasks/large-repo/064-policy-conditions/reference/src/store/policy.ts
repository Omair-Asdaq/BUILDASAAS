import type { Attributes } from '../attributes.js';
import type { Clock } from '../clock.js';
import { compileCondition } from '../conditions/expression.js';
import { AuthzError } from '../errors.js';
import { compareBindings } from '../model/bindings.js';
import type { Binding, BindingInput } from '../model/bindings.js';
import type { Deny, DenyInput } from '../model/denies.js';
import { Sequence } from '../model/ids.js';
import { checkPermissions } from '../model/permission.js';
import { Directory, sameSubject } from '../model/principals.js';
import type { Group, Subject, User } from '../model/principals.js';
import { ResourceTree } from '../model/resources.js';
import type { Resource, ResourceInput } from '../model/resources.js';
import { RoleCatalog } from '../model/roles.js';
import type { Role, RoleInput } from '../model/roles.js';

export type PolicyChange =
  | { readonly kind: 'role'; readonly name: string }
  | { readonly kind: 'user'; readonly id: string }
  | { readonly kind: 'group'; readonly id: string }
  | { readonly kind: 'membership'; readonly group: string }
  | { readonly kind: 'resource'; readonly id: string }
  | { readonly kind: 'binding'; readonly id: string }
  | { readonly kind: 'deny'; readonly id: string }
  | { readonly kind: 'attributes'; readonly target: 'user' | 'resource'; readonly id: string };

export type ChangeListener = (change: PolicyChange) => void;

/**
 * Everything a decision is made from: roles, users and groups, resources, bindings. Every change goes through
 * here, is announced to listeners, and (when it can change a decision) bumps `version`, which the decision
 * cache keys on.
 */
export class Policy {
  readonly roles = new RoleCatalog();
  readonly directory = new Directory();
  readonly resources = new ResourceTree();
  /** Bumped by every change that can change a decision. */
  version = 0;
  private readonly bindingMap = new Map<string, Binding>();
  private readonly bindingIds = new Sequence('b');
  private readonly denyMap = new Map<string, Deny>();
  private readonly denyIds = new Sequence('d');
  private readonly listeners = new Set<ChangeListener>();

  constructor(readonly clock: Clock) {}

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(change: PolicyChange, decisive = true): void {
    if (decisive) {
      this.version += 1;
    }
    for (const listener of this.listeners) {
      listener(change);
    }
  }

  // ---- roles

  defineRole(input: RoleInput): Role {
    const role = this.roles.define(input);
    this.changed({ kind: 'role', name: role.name });
    return role;
  }

  removeRole(name: string): void {
    const bound = [...this.bindingMap.values()].find((binding) => binding.role === name);
    if (bound !== undefined) {
      throw new AuthzError('in_use', `role ${name} is bound by ${bound.id}`);
    }
    this.roles.remove(name);
    this.changed({ kind: 'role', name });
  }

  // ---- users and groups

  addUser(input: { id: string; name?: string; attributes?: Attributes }): User {
    const user = this.directory.addUser(input);
    this.changed({ kind: 'user', id: user.id });
    return user;
  }

  /** Changes some of a user's attributes. Conditions read them, so cached decisions go. */
  updateUser(id: string, patch: Attributes): User {
    const user = this.directory.updateUser(id, patch);
    this.changed({ kind: 'attributes', target: 'user', id });
    return user;
  }

  setDisabled(id: string, disabled: boolean): User {
    const user = this.directory.setDisabled(id, disabled);
    this.changed({ kind: 'user', id });
    return user;
  }

  /** Removes a user, their memberships and the bindings and denies that name them. */
  removeUser(id: string): void {
    this.directory.removeUser(id);
    this.dropBindingsOf({ kind: 'user', id });
    this.dropDeniesOf({ kind: 'user', id });
    this.changed({ kind: 'user', id });
  }

  addGroup(input: { id: string; name?: string }): Group {
    const group = this.directory.addGroup(input);
    this.changed({ kind: 'group', id: group.id });
    return group;
  }

  addMember(group: string, member: Subject): void {
    this.directory.addMember(group, member);
    this.changed({ kind: 'membership', group });
  }

  removeMember(group: string, member: Subject): void {
    if (this.directory.removeMember(group, member)) {
      this.changed({ kind: 'membership', group });
    }
  }

  removeGroup(id: string): void {
    this.directory.removeGroup(id);
    this.dropBindingsOf({ kind: 'group', id });
    this.dropDeniesOf({ kind: 'group', id });
    this.changed({ kind: 'group', id });
  }

  // ---- resources

  addResource(input: ResourceInput): Resource {
    if (input.owner !== undefined && input.owner !== null) {
      this.directory.user(input.owner);
    }
    const resource = this.resources.add(input);
    this.changed({ kind: 'resource', id: resource.id });
    return resource;
  }

  moveResource(id: string, parent: string | null): Resource {
    if (parent !== null) {
      this.resources.get(parent);
    }
    const resource = this.resources.move(id, parent);
    this.changed({ kind: 'resource', id });
    return resource;
  }

  /** Changes some of a resource's attributes; like a user's, conditions read them. */
  updateResource(id: string, patch: Attributes): Resource {
    const resource = this.resources.updateAttributes(id, patch);
    this.changed({ kind: 'attributes', target: 'resource', id });
    return resource;
  }

  /** Removes a resource with nothing below it, and the bindings and denies on it. */
  removeResource(id: string): void {
    this.resources.remove(id);
    for (const binding of [...this.bindingMap.values()]) {
      if (binding.scope === id) {
        this.bindingMap.delete(binding.id);
      }
    }
    for (const deny of [...this.denyMap.values()]) {
      if (deny.scope === id) {
        this.denyMap.delete(deny.id);
      }
    }
    this.changed({ kind: 'resource', id });
  }

  // ---- bindings

  private checkSubject(subject: unknown, what: string): Subject {
    const candidate = subject as { kind?: unknown; id?: unknown } | null;
    const kind = candidate?.kind;
    const id = candidate?.id;
    if ((kind !== 'user' && kind !== 'group') || typeof id !== 'string') {
      throw new AuthzError(what === 'binding' ? 'invalid_binding' : 'invalid_request', `a ${what} names a user or a group`);
    }
    const checked: Subject = { kind, id };
    if (!this.directory.hasSubject(checked)) {
      throw new AuthzError('not_found', `no ${checked.kind} ${checked.id}`);
    }
    return checked;
  }

  private checkCondition(condition: string | null | undefined): string | null {
    if (condition === undefined || condition === null) {
      return null;
    }
    compileCondition(condition);
    return condition;
  }

  /**
   * Gives a role to a subject on a scope, under a condition if one is given. The role, the subject and the
   * scope must exist, and the condition must compile.
   */
  bind(input: BindingInput): Binding {
    this.roles.get(input.role);
    this.checkSubject(input.subject, 'binding');
    this.resources.get(input.scope);
    const condition = this.checkCondition(input.condition);
    const now = this.clock.now();
    if (input.expiresAt !== undefined && input.expiresAt !== null && input.expiresAt <= now) {
      throw new AuthzError('invalid_binding', 'a binding cannot expire before it is made');
    }
    const binding: Binding = {
      id: this.bindingIds.next(),
      role: input.role,
      subject: { kind: input.subject.kind, id: input.subject.id },
      scope: input.scope,
      expiresAt: input.expiresAt ?? null,
      condition,
      createdAt: now,
    };
    this.bindingMap.set(binding.id, binding);
    this.changed({ kind: 'binding', id: binding.id });
    return binding;
  }

  /** Puts back a binding exactly as it was (an import): its id and times are kept. */
  restoreBinding(binding: Binding): void {
    if (this.bindingMap.has(binding.id)) {
      throw new AuthzError('duplicate', `binding ${binding.id} already exists`);
    }
    this.roles.get(binding.role);
    if (!this.directory.hasSubject(binding.subject)) {
      throw new AuthzError('not_found', `no ${binding.subject.kind} ${binding.subject.id}`);
    }
    this.resources.get(binding.scope);
    const condition = this.checkCondition(binding.condition);
    this.bindingIds.saw(binding.id);
    this.bindingMap.set(binding.id, { ...binding, condition });
    this.changed({ kind: 'binding', id: binding.id });
  }

  unbind(id: string): void {
    if (!this.bindingMap.delete(id)) {
      throw new AuthzError('not_found', `no binding ${id}`);
    }
    this.changed({ kind: 'binding', id });
  }

  binding(id: string): Binding {
    const binding = this.bindingMap.get(id);
    if (binding === undefined) {
      throw new AuthzError('not_found', `no binding ${id}`);
    }
    return binding;
  }

  /** Every binding, oldest first. */
  bindings(): Binding[] {
    return [...this.bindingMap.values()].sort(compareBindings);
  }

  bindingsAt(scope: string): Binding[] {
    return this.bindings().filter((binding) => binding.scope === scope);
  }

  bindingsOf(subject: Subject): Binding[] {
    return this.bindings().filter((binding) => sameSubject(binding.subject, subject));
  }

  private dropBindingsOf(subject: Subject): void {
    for (const binding of this.bindingsOf(subject)) {
      this.bindingMap.delete(binding.id);
    }
  }

  // ---- denies

  private checkDeny(input: DenyInput): Omit<Deny, 'id' | 'createdAt'> {
    const subject = this.checkSubject(input.subject, 'deny');
    this.resources.get(input.scope);
    if (!Array.isArray(input.permissions) || input.permissions.length === 0) {
      throw new AuthzError('invalid_permission', 'a deny needs at least one permission');
    }
    const permissions = checkPermissions(input.permissions);
    const except = (input.except ?? []).map((other) => this.checkSubject(other, 'deny'));
    return { subject, scope: input.scope, permissions, condition: this.checkCondition(input.condition), except };
  }

  /** Takes access away below a scope: see `Deny`. */
  deny(input: DenyInput): Deny {
    const checked = this.checkDeny(input);
    const deny: Deny = { ...checked, id: this.denyIds.next(), createdAt: this.clock.now() };
    this.denyMap.set(deny.id, deny);
    this.changed({ kind: 'deny', id: deny.id });
    return deny;
  }

  /** Puts back a deny exactly as it was (an import). */
  restoreDeny(deny: Deny): void {
    if (this.denyMap.has(deny.id)) {
      throw new AuthzError('duplicate', `deny ${deny.id} already exists`);
    }
    const checked = this.checkDeny(deny);
    this.denyIds.saw(deny.id);
    this.denyMap.set(deny.id, { ...checked, id: deny.id, createdAt: deny.createdAt });
    this.changed({ kind: 'deny', id: deny.id });
  }

  removeDeny(id: string): void {
    if (!this.denyMap.delete(id)) {
      throw new AuthzError('not_found', `no deny ${id}`);
    }
    this.changed({ kind: 'deny', id });
  }

  /** Every deny, oldest first. */
  denies(): Deny[] {
    return [...this.denyMap.values()].sort(compareBindings);
  }

  deniesAt(scope: string): Deny[] {
    return this.denies().filter((deny) => deny.scope === scope);
  }

  /** A removed subject's denies go, and it leaves every exception list. */
  private dropDeniesOf(subject: Subject): void {
    for (const deny of [...this.denyMap.values()]) {
      if (sameSubject(deny.subject, subject)) {
        this.denyMap.delete(deny.id);
      } else if (deny.except.some((other) => sameSubject(other, subject))) {
        this.denyMap.set(deny.id, { ...deny, except: deny.except.filter((other) => !sameSubject(other, subject)) });
      }
    }
  }
}
