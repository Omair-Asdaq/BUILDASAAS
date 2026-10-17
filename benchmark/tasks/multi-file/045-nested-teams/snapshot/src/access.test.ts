import { describe, expect, it } from 'vitest';

import { AccessError } from './errors.js';
import { actionsOf, roleAllows } from './roles.js';
import { AccessService } from './service.js';

function refusal(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    if (error instanceof AccessError) {
      return error.code;
    }
    throw error;
  }
  throw new Error('expected an AccessError');
}

/** A workspace `acme` with a folder `product` holding the document `roadmap`, and three users. */
function workspace(): AccessService {
  let now = 1_000;
  const service = new AccessService({ clock: () => (now += 1) });
  service.addResource('acme', 'workspace', 'Acme');
  service.addResource('product', 'folder', 'Product', 'acme');
  service.addResource('roadmap', 'document', 'Roadmap', 'product');
  service.addUser('ana', 'Ana');
  service.addUser('ben', 'Ben');
  service.addUser('cy', 'Cy');
  return service;
}

describe('roles', () => {
  it('allow an action from the lowest role that needs it upwards', () => {
    expect(actionsOf('viewer')).toEqual(['read']);
    expect(actionsOf('editor')).toEqual(['read', 'comment', 'write']);
    expect(roleAllows('owner', 'delete')).toBe(true);
    expect(roleAllows('editor', 'share')).toBe(false);
  });
});

describe('access', () => {
  it('follows a grant to a user, as far as the role allows', () => {
    const service = workspace();
    service.grant('roadmap', { kind: 'user', id: 'ana' }, 'commenter');
    expect(service.can('ana', 'comment', 'roadmap')).toBe(true);
    expect(service.can('ana', 'write', 'roadmap')).toBe(false);
    expect(service.can('ben', 'read', 'roadmap')).toBe(false);
  });

  it('reaches everything inside the resource a grant is made on', () => {
    const service = workspace();
    service.grant('acme', { kind: 'user', id: 'ana' }, 'viewer');
    expect(service.can('ana', 'read', 'roadmap')).toBe(true);
    expect(service.check('ana', 'read', 'roadmap').via).toMatchObject({
      resourceId: 'acme',
      principal: { kind: 'user', id: 'ana' },
    });
  });

  it('takes the highest role among every grant that reaches the user', () => {
    const service = workspace();
    service.createTeam('design', 'Design');
    service.addMember('design', 'ana');
    service.grant('roadmap', { kind: 'user', id: 'ana' }, 'viewer');
    service.grant('acme', { kind: 'team', id: 'design' }, 'editor');
    const decision = service.check('ana', 'write', 'roadmap');
    expect(decision).toMatchObject({ allowed: true, role: 'editor' });
    expect(decision.via).toMatchObject({ resourceId: 'acme', principal: { kind: 'team', id: 'design' } });
  });

  it('breaks a tie by the nearer resource, then the user before a team, then the id', () => {
    const service = workspace();
    service.createTeam('web', 'Web');
    service.createTeam('apps', 'Apps');
    service.addMember('web', 'ana');
    service.addMember('apps', 'ana');
    service.grant('acme', { kind: 'user', id: 'ana' }, 'editor');
    service.grant('product', { kind: 'team', id: 'web' }, 'editor');
    expect(service.check('ana', 'write', 'roadmap').via?.resourceId).toBe('product');
    service.grant('product', { kind: 'user', id: 'ana' }, 'editor');
    expect(service.check('ana', 'write', 'roadmap').via?.principal).toEqual({ kind: 'user', id: 'ana' });
    service.revoke('product', { kind: 'user', id: 'ana' });
    service.grant('product', { kind: 'team', id: 'apps' }, 'editor');
    expect(service.check('ana', 'write', 'roadmap').via?.principal).toEqual({ kind: 'team', id: 'apps' });
  });

  it('reaches a team through its members, and stops when a member leaves', () => {
    const service = workspace();
    service.createTeam('design', 'Design');
    service.addMember('design', 'ben');
    service.grant('product', { kind: 'team', id: 'design' }, 'viewer');
    expect(service.can('ben', 'read', 'roadmap')).toBe(true);
    service.removeMember('design', 'ben');
    expect(service.can('ben', 'read', 'roadmap')).toBe(false);
    expect(refusal(() => service.removeMember('design', 'ben'))).toBe('not_a_member');
  });

  it('denies a deactivated user everything', () => {
    const service = workspace();
    service.grant('acme', { kind: 'user', id: 'cy' }, 'owner');
    service.deactivateUser('cy');
    expect(service.check('cy', 'read', 'roadmap')).toMatchObject({ allowed: false, role: null, inactive: true });
    expect(service.accessList('roadmap')).toEqual([]);
  });

  it('removes the grants of a deleted team', () => {
    const service = workspace();
    service.createTeam('design', 'Design');
    service.addMember('design', 'ana');
    service.grant('product', { kind: 'team', id: 'design' }, 'editor');
    service.deleteTeam('design');
    expect(service.grants.on('product')).toEqual([]);
    expect(service.can('ana', 'read', 'roadmap')).toBe(false);
    expect(refusal(() => service.teams.get('design'))).toBe('unknown_team');
  });

  it('lists who has access to a resource, and through which grant', () => {
    const service = workspace();
    service.createTeam('design', 'Design');
    service.addMember('design', 'ana');
    service.addMember('design', 'ben');
    service.grant('acme', { kind: 'team', id: 'design' }, 'viewer');
    service.grant('roadmap', { kind: 'user', id: 'ben' }, 'owner');
    expect(service.accessList('roadmap')).toMatchObject([
      { userId: 'ana', role: 'viewer', via: { resourceId: 'acme', principal: { kind: 'team', id: 'design' } } },
      { userId: 'ben', role: 'owner', via: { resourceId: 'roadmap', principal: { kind: 'user', id: 'ben' } } },
    ]);
  });

  it('refuses what does not exist or does not fit', () => {
    const service = workspace();
    expect(refusal(() => service.grant('roadmap', { kind: 'team', id: 'ghosts' }, 'viewer'))).toBe('unknown_team');
    expect(refusal(() => service.grant('roadmap', { kind: 'user', id: 'ana' }, 'admin'))).toBe('invalid_role');
    expect(refusal(() => service.check('ana', 'print', 'roadmap'))).toBe('invalid_action');
    expect(refusal(() => service.addResource('notes', 'document', 'Notes', 'roadmap'))).toBe('invalid_kind');
    expect(refusal(() => service.removeResource('product'))).toBe('resource_not_empty');
    expect(refusal(() => service.addUser('Ana B', 'Ana B'))).toBe('invalid_id');
  });
});

describe('the audit log', () => {
  it('says why each check was decided', () => {
    const service = workspace();
    service.createTeam('design', 'Design');
    service.addMember('design', 'ana');
    service.grant('product', { kind: 'team', id: 'design' }, 'editor');
    service.check('ana', 'write', 'roadmap');
    service.check('ana', 'delete', 'roadmap');
    service.check('ben', 'read', 'roadmap');
    service.deactivateUser('ana');
    service.check('ana', 'read', 'roadmap');
    expect(service.audit.entries().map((entry) => entry.text)).toEqual([
      'ana may write roadmap: editor via team:design on product',
      'ana may not delete roadmap: editor via team:design on product, which does not allow it',
      'ben may not read roadmap: no grant reaches them',
      'ana may not read roadmap: the account is deactivated',
    ]);
    expect(service.audit.denied()).toHaveLength(3);
    expect(service.audit.entries().map((entry) => entry.at)).toEqual([1001, 1002, 1003, 1004]);
  });
});
