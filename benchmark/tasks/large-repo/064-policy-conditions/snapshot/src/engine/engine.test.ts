import { describe, expect, it } from 'vitest';
import { DAY } from '../clock.js';
import { acme } from '../testing/fixtures.js';

describe('decisions', () => {
  it('grants through groups and inheritance, nearest scope first', () => {
    const { service } = acme();
    expect(service.check('bob', 'read', 'pipeline.xlsx')).toEqual({ allowed: true, reason: 'allowed', bindingId: 'b-1' });
    expect(service.check('ada', 'read', 'design.md')).toEqual({ allowed: true, reason: 'allowed', bindingId: 'b-2' });
    expect(service.check('ada', 'admin', 'legal')).toEqual({ allowed: true, reason: 'allowed', bindingId: 'b-3' });
    expect(service.check('cy', 'read', 'design.md')).toEqual({ allowed: true, reason: 'allowed', bindingId: 'b-4' });
    expect(service.check('bob', 'write', 'design.md')).toEqual({ allowed: false, reason: 'no_matching_binding' });
    expect(service.check('cy', 'read', 'pipeline.xlsx')).toEqual({ allowed: false, reason: 'no_matching_binding' });
  });

  it('refuses unknown users and resources, and disabled users', () => {
    const { service } = acme();
    expect(service.check('zed', 'read', 'acme').reason).toBe('unknown_principal');
    expect(service.check('bob', 'read', 'nowhere').reason).toBe('unknown_resource');
    service.policy.setDisabled('bob', true);
    expect(service.check('bob', 'read', 'acme').reason).toBe('disabled_principal');
    expect(() => service.check('bob', 'Read!', 'acme')).toThrow(expect.objectContaining({ code: 'invalid_request' }));
  });

  it('stops granting when a binding expires, and explains why', () => {
    const { service, clock } = acme();
    const binding = service.policy.bind({ role: 'editor', subject: { kind: 'user', id: 'bob' }, scope: 'sales', expiresAt: clock.now() + DAY });
    expect(service.check('bob', 'write', 'pipeline.xlsx')).toMatchObject({ allowed: true, bindingId: binding.id });
    clock.advance(DAY);
    expect(service.check('bob', 'write', 'pipeline.xlsx').allowed).toBe(false);
    const explanation = service.explain('bob', 'write', 'pipeline.xlsx');
    expect(explanation.considered.map((item) => [item.bindingId, item.outcome])).toEqual([
      [binding.id, 'expired'],
      ['b-1', 'lacks_permission'],
    ]);
  });

  it('caches decisions until the policy changes', () => {
    const { service } = acme();
    const cache = service.authorizer.cache;
    service.check('bob', 'read', 'acme');
    service.check('bob', 'read', 'acme');
    expect(cache?.hits).toBe(1);
    service.policy.removeMember('staff', { kind: 'user', id: 'bob' });
    expect(service.check('bob', 'read', 'acme').allowed).toBe(false);
    expect(cache?.hits).toBe(1);
  });

  it('records decisions and changes in the audit log', () => {
    const { service } = acme();
    service.check('bob', 'write', 'design.md');
    service.policy.bind({ role: 'viewer', subject: { kind: 'user', id: 'cy' }, scope: 'sales' });
    const decisions = service.audit.entries({ kind: 'decision' });
    expect(decisions.at(-1)).toMatchObject({ principal: 'bob', action: 'write', resource: 'design.md', allowed: false, reason: 'no_matching_binding' });
    expect(service.audit.entries({ kind: 'change' }).at(-1)).toMatchObject({ change: { kind: 'binding', id: 'b-5' } });
  });
});

describe('the policy model', () => {
  it('expands inherited permissions and refuses inheritance cycles and bad patterns', () => {
    const { service } = acme();
    expect(service.policy.roles.permissionsOf('admin')).toEqual(['*:admin', '*:audit', '*:create', 'document:write', 'document:create', '*:read']);
    expect(() => service.policy.defineRole({ name: 'viewer', permissions: ['*:read'], inherits: ['admin'] })).toThrow(expect.objectContaining({ code: 'cycle' }));
    expect(service.policy.roles.get('viewer').inherits).toEqual([]);
    expect(() => service.policy.defineRole({ name: 'odd', permissions: ['read'] })).toThrow(expect.objectContaining({ code: 'invalid_permission' }));
    expect(() => service.policy.removeRole('viewer')).toThrow(expect.objectContaining({ code: 'in_use' }));
  });

  it('nests groups and refuses a group inside itself', () => {
    const { service } = acme();
    expect(service.policy.directory.groupsOf('ada')).toEqual(['engineering', 'staff']);
    expect(service.policy.directory.membersOf('staff')).toEqual(['ada', 'bob', 'dan', 'eve']);
    expect(() => service.policy.addMember('engineering', { kind: 'group', id: 'staff' })).toThrow(expect.objectContaining({ code: 'cycle' }));
  });

  it('keeps the resource tree a tree', () => {
    const { service } = acme();
    expect(service.policy.resources.ancestors('design.md').map((r) => r.id)).toEqual(['design.md', 'eng', 'acme']);
    expect(() => service.policy.moveResource('eng', 'design.md')).toThrow(expect.objectContaining({ code: 'cycle' }));
    service.policy.moveResource('design.md', 'sales');
    expect(service.check('cy', 'read', 'design.md').allowed).toBe(false);
  });
});
