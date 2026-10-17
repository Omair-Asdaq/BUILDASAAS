// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';

import { AccessError } from '../snapshot/src/errors.js';
import { AccessService } from '../snapshot/src/service.js';

type Loose = AccessService & {
  setParentTeam(teamId: string, parentTeamId: string | null): void;
  everyone(teamId: string): string[];
};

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

/**
 * `acme` > `product` > `roadmap`, and `acme` > `ops` > `runbook`. Teams: `design` holds `frontend`, which
 * holds `web`; `mobile` is in `design` too. Members: ana in `web`, ben in `mobile`, cy in `design`,
 * dee in no team.
 */
function organisation(): Loose {
  const service = new AccessService({ clock: () => 0 }) as Loose;
  service.addResource('acme', 'workspace', 'Acme');
  service.addResource('product', 'folder', 'Product', 'acme');
  service.addResource('roadmap', 'document', 'Roadmap', 'product');
  service.addResource('ops', 'folder', 'Ops', 'acme');
  service.addResource('runbook', 'document', 'Runbook', 'ops');
  for (const id of ['ana', 'ben', 'cy', 'dee']) {
    service.addUser(id, id.toUpperCase());
  }
  for (const id of ['design', 'frontend', 'web', 'mobile']) {
    service.createTeam(id, id);
  }
  service.setParentTeam('frontend', 'design');
  service.setParentTeam('web', 'frontend');
  service.setParentTeam('mobile', 'design');
  service.addMember('web', 'ana');
  service.addMember('mobile', 'ben');
  service.addMember('design', 'cy');
  return service;
}

const team = (id: string): { kind: 'team'; id: string } => ({ kind: 'team', id });

describe('a grant to a team reaches the members of its sub-teams', () => {
  it('at any depth, in a check', () => {
    const service = organisation();
    service.grant('product', team('design'), 'editor');
    expect(service.can('ana', 'write', 'roadmap')).toBe(true);
    expect(service.can('ben', 'write', 'roadmap')).toBe(true);
    expect(service.can('cy', 'write', 'roadmap')).toBe(true);
    expect(service.can('dee', 'read', 'roadmap')).toBe(false);
    expect(service.can('ana', 'read', 'runbook')).toBe(false);
  });

  it('names the chain of teams it came through', () => {
    const service = organisation();
    service.grant('product', team('design'), 'editor');
    expect(service.check('ana', 'write', 'roadmap').via).toEqual({
      resourceId: 'product',
      principal: team('design'),
      through: ['web', 'frontend', 'design'],
    });
    expect(service.check('ben', 'write', 'roadmap').via).toEqual({
      resourceId: 'product',
      principal: team('design'),
      through: ['mobile', 'design'],
    });
    expect(service.check('cy', 'write', 'roadmap').via).toEqual({
      resourceId: 'product',
      principal: team('design'),
      through: ['design'],
    });
    service.grant('roadmap', { kind: 'user', id: 'dee' }, 'viewer');
    expect(service.check('dee', 'read', 'roadmap').via).toEqual({
      resourceId: 'roadmap',
      principal: { kind: 'user', id: 'dee' },
      through: [],
    });
  });

  it('takes the shortest chain when a user reaches the team in more than one way', () => {
    const service = organisation();
    service.addMember('frontend', 'ana');
    service.grant('product', team('design'), 'viewer');
    expect(service.check('ana', 'read', 'roadmap').via?.through).toEqual(['frontend', 'design']);
    service.createTeam('apps', 'Apps');
    service.setParentTeam('apps', 'design');
    service.addMember('apps', 'ana');
    service.removeMember('frontend', 'ana');
    // `apps` and `web` reach `design`; `apps` is shorter.
    expect(service.check('ana', 'read', 'roadmap').via?.through).toEqual(['apps', 'design']);
    service.addMember('mobile', 'ana');
    // `apps` and `mobile` are equally short; `apps` sorts first.
    expect(service.check('ana', 'read', 'roadmap').via?.through).toEqual(['apps', 'design']);
  });

  it('in the access list of a resource, with the same via', () => {
    const service = organisation();
    service.grant('acme', team('frontend'), 'commenter');
    service.grant('roadmap', team('mobile'), 'viewer');
    expect(service.accessList('roadmap')).toEqual([
      {
        userId: 'ana',
        role: 'commenter',
        via: { resourceId: 'acme', principal: team('frontend'), through: ['web', 'frontend'] },
      },
      { userId: 'ben', role: 'viewer', via: { resourceId: 'roadmap', principal: team('mobile'), through: ['mobile'] } },
    ]);
    service.grant('acme', team('design'), 'owner');
    expect(service.accessList('runbook').map((row) => [row.userId, row.role])).toEqual([
      ['ana', 'owner'],
      ['ben', 'owner'],
      ['cy', 'owner'],
    ]);
  });

  it('stops when the team is moved out, or the member leaves', () => {
    const service = organisation();
    service.grant('product', team('design'), 'viewer');
    service.setParentTeam('frontend', null);
    expect(service.can('ana', 'read', 'roadmap')).toBe(false);
    expect(service.accessList('roadmap').map((row) => row.userId)).toEqual(['ben', 'cy']);
    service.setParentTeam('frontend', 'design');
    expect(service.can('ana', 'read', 'roadmap')).toBe(true);
    service.setParentTeam('web', 'mobile');
    expect(service.check('ana', 'read', 'roadmap').via?.through).toEqual(['web', 'mobile', 'design']);
    service.removeMember('web', 'ana');
    expect(service.can('ana', 'read', 'roadmap')).toBe(false);
  });

  it('never reaches a deactivated user', () => {
    const service = organisation();
    service.grant('product', team('design'), 'owner');
    service.deactivateUser('ana');
    expect(service.check('ana', 'read', 'roadmap')).toMatchObject({ allowed: false, inactive: true });
    expect(service.accessList('roadmap').map((row) => row.userId)).toEqual(['ben', 'cy']);
  });

  it('keeps the rule for which grant decides', () => {
    const service = organisation();
    service.grant('product', team('design'), 'editor');
    service.grant('acme', { kind: 'user', id: 'ana' }, 'owner');
    expect(service.check('ana', 'share', 'roadmap')).toMatchObject({ allowed: true, role: 'owner' });
    service.grant('product', { kind: 'user', id: 'ana' }, 'editor');
    service.revoke('acme', { kind: 'user', id: 'ana' });
    expect(service.check('ana', 'write', 'roadmap').via?.principal).toEqual({ kind: 'user', id: 'ana' });
    service.revoke('product', { kind: 'user', id: 'ana' });
    // `web` is nearer to ana than `design`, but a tie between two teams goes by id: design < web.
    service.grant('product', team('web'), 'editor');
    expect(service.check('ana', 'write', 'roadmap').via?.principal).toEqual(team('design'));
  });
});

describe('the team tree', () => {
  it('reports each team\'s parent', () => {
    const service = organisation();
    expect((service.teams.get('web') as unknown as { parentId: string | null }).parentId).toBe('frontend');
    expect((service.teams.get('design') as unknown as { parentId: string | null }).parentId).toBeNull();
  });

  it('refuses a cycle, and changes nothing', () => {
    const service = organisation();
    service.grant('product', team('design'), 'viewer');
    expect(refusal(() => service.setParentTeam('design', 'design'))).toBe('team_cycle');
    expect(refusal(() => service.setParentTeam('design', 'frontend'))).toBe('team_cycle');
    expect(refusal(() => service.setParentTeam('design', 'web'))).toBe('team_cycle');
    expect(refusal(() => service.setParentTeam('frontend', 'web'))).toBe('team_cycle');
    expect(refusal(() => service.setParentTeam('web', 'ghosts'))).toBe('unknown_team');
    expect(refusal(() => service.setParentTeam('ghosts', 'web'))).toBe('unknown_team');
    expect(service.check('ana', 'read', 'roadmap').via?.through).toEqual(['web', 'frontend', 'design']);
    expect((service.teams.get('design') as unknown as { parentId: string | null }).parentId).toBeNull();
  });

  it('lists everyone in a team, and its direct members apart', () => {
    const service = organisation();
    service.addMember('frontend', 'ana');
    expect(service.everyone('design')).toEqual(['ana', 'ben', 'cy']);
    expect(service.everyone('frontend')).toEqual(['ana']);
    expect(service.everyone('mobile')).toEqual(['ben']);
    expect(service.teams.members('design')).toEqual(['cy']);
  });

  it('refuses to delete a team that still holds teams', () => {
    const service = organisation();
    service.grant('product', team('frontend'), 'viewer');
    expect(refusal(() => service.deleteTeam('frontend'))).toBe('team_has_subteams');
    expect(service.grants.on('product')).toHaveLength(1);
    expect(service.can('ana', 'read', 'roadmap')).toBe(true);
    service.setParentTeam('web', 'design');
    service.deleteTeam('frontend');
    expect(service.grants.on('product')).toEqual([]);
    expect(service.everyone('design')).toEqual(['ana', 'ben', 'cy']);
  });
});

describe('the audit text', () => {
  it('names the teams between the user and the granted team', () => {
    const service = organisation();
    service.grant('product', team('design'), 'editor');
    service.check('ana', 'write', 'roadmap');
    service.check('ben', 'delete', 'roadmap');
    service.check('cy', 'write', 'roadmap');
    expect(service.audit.entries().map((entry) => entry.text)).toEqual([
      'ana may write roadmap: editor via team:design (through team:web, team:frontend) on product',
      'ben may not delete roadmap: editor via team:design (through team:mobile) on product, which does not allow it',
      'cy may write roadmap: editor via team:design on product',
    ]);
  });
});

describe('what already held still holds', () => {
  it('decides and explains a flat organisation as before', () => {
    const service = new AccessService({ clock: () => 7 });
    service.addResource('acme', 'workspace', 'Acme');
    service.addResource('notes', 'document', 'Notes', 'acme');
    service.addUser('ana', 'Ana');
    service.addUser('ben', 'Ben');
    service.createTeam('ops', 'Ops');
    service.addMember('ops', 'ben');
    service.grant('acme', { kind: 'team', id: 'ops' }, 'commenter');
    service.grant('notes', { kind: 'user', id: 'ana' }, 'viewer');
    expect(service.can('ben', 'comment', 'notes')).toBe(true);
    expect(service.can('ana', 'comment', 'notes')).toBe(false);
    expect(service.audit.entries().map((entry) => entry.text)).toEqual([
      'ben may comment notes: commenter via team:ops on acme',
      'ana may not comment notes: viewer via user:ana on notes, which does not allow it',
    ]);
    service.deleteTeam('ops');
    expect(service.can('ben', 'read', 'notes')).toBe(false);
  });
});
