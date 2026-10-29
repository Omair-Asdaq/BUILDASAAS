import { describe, expect, it } from 'vitest';
import { DAY } from './clock.js';
import { handle } from './api/router.js';
import { guard } from './api/middleware.js';
import { Delegations } from './delegation/delegation.js';
import { diffPolicies } from './io/diff.js';
import { exportPolicy } from './io/document.js';
import { failingExpectations, parseExpectations } from './policy-tests/assertions.js';
import { AccessRequests } from './requests/access-requests.js';
import { Recertification } from './review/recertification.js';
import { ShareLinks } from './sharing/links.js';
import { whatIf } from './simulate/what-if.js';
import { recordsFromCsv, syncDirectory } from './sync/directory-sync.js';
import { acme } from './testing/fixtures.js';
import { TokenStore } from './tokens/tokens.js';

describe('around the authorizer', () => {
  it('serves the API, checking the caller first', () => {
    const { service } = acme();
    const body = { role: 'editor', subject: { kind: 'user', id: 'bob' }, scope: 'sales' };
    expect(handle(service, { method: 'POST', path: '/bindings', caller: 'bob', body })).toMatchObject({ status: 403, body: { error: { code: 'forbidden' } } });
    expect(handle(service, { method: 'POST', path: '/bindings', caller: 'ada', body })).toMatchObject({ status: 201, body: { id: 'b-5' } });
    expect(handle(service, { method: 'GET', path: '/resources/pipeline.xlsx/who-can/write', caller: 'ada' })).toEqual({ status: 200, body: ['ada', 'bob'] });
    expect(handle(service, { method: 'GET', path: '/resources/sales/who-can/write', caller: 'ada' })).toEqual({ status: 200, body: [] });
    expect(handle(service, { method: 'POST', path: '/check', caller: 'bob', body: { action: 'write', resource: 'pipeline.xlsx' } })).toMatchObject({ status: 200, body: { allowed: true } });
  });

  it('limits a token to its own permissions and its user’s access', () => {
    const { service, clock } = acme();
    const tokens = new TokenStore(service, clock);
    const token = tokens.issue('ada', ['document:read'], DAY);
    expect(tokens.check(token.id, 'read', 'contract.pdf')).toMatchObject({ allowed: true });
    expect(tokens.check(token.id, 'write', 'design.md')).toEqual({ allowed: false, reason: 'token_scope' });
    clock.advance(DAY);
    expect(tokens.check(token.id, 'read', 'design.md')).toEqual({ allowed: false, reason: 'token_invalid' });
  });

  it('grants approved access requests for a while', () => {
    const { service, clock } = acme();
    const requests = new AccessRequests(service, clock);
    const request = requests.open({ requester: 'bob', role: 'editor', scope: 'sales', reason: 'quarter-end pipeline cleanup', durationMs: DAY });
    expect(() => requests.approve(request.id, 'bob')).toThrow(expect.objectContaining({ code: 'forbidden' }));
    expect(requests.inbox('ada').map((r) => r.id)).toEqual([request.id]);
    requests.approve(request.id, 'ada');
    expect(service.check('bob', 'write', 'pipeline.xlsx').allowed).toBe(true);
    clock.advance(DAY);
    expect(service.check('bob', 'write', 'pipeline.xlsx').allowed).toBe(false);
  });

  it('syncs the directory from an HR feed', () => {
    const { service } = acme();
    const report = syncDirectory(
      service.policy,
      recordsFromCsv('id,name,department,level,groups\nada,Ada,eng,6,engineering\neve,Eve,eng,2,\nbob,Bob,sales,3,\ncy,Cy,eng,,\nfay,Fay,eng,1,engineering'),
      ['engineering'],
    );
    expect(report).toMatchObject({ added: ['fay'], disabled: ['dan'], joined: [{ user: 'fay', group: 'engineering' }], left: [{ user: 'eve', group: 'engineering' }] });
    expect(service.policy.directory.user('ada').attributes).toEqual({ department: 'eng', level: 6 });
    expect(service.check('fay', 'write', 'design.md').allowed).toBe(true);
    expect(service.check('eve', 'write', 'design.md').allowed).toBe(false);
  });

  it('shows what a change would do before it is made', () => {
    const { service } = acme();
    const changes = whatIf(service.policy, (copy) => copy.removeMember('staff', { kind: 'user', id: 'dan' }), [
      { principal: 'dan', action: 'read', resource: 'contract.pdf' },
      { principal: 'bob', action: 'read', resource: 'contract.pdf' },
    ]);
    expect(changes.map((change) => [change.principal, change.after.reason])).toEqual([['dan', 'no_matching_binding']]);
    expect(service.check('dan', 'read', 'contract.pdf').allowed).toBe(true);
  });

  it('delegates, shares by link, and recertifies', () => {
    const { service, clock } = acme();
    const delegations = new Delegations(service.policy, clock);
    const delegation = delegations.delegate('ada', 'bob', 'acme', clock.now() + DAY);
    expect(service.check('bob', 'admin', 'legal').allowed).toBe(true);
    delegations.revoke(delegation.id);
    expect(service.check('bob', 'admin', 'legal').allowed).toBe(false);
    const links = new ShareLinks(service.policy, clock, () => 'tok');
    links.create({ role: 'viewer', resource: 'eng', createdBy: 'ada', ttlMs: DAY, maxUses: 1 });
    expect(links.check('tok', 'read', 'design.md')).toEqual({ allowed: true });
    expect(links.check('tok', 'read', 'design.md')).toEqual({ allowed: false, reason: 'link_used_up' });
    const certification = new Recertification(service.policy, clock);
    const campaign = certification.start('eng', DAY);
    certification.record(campaign.id, 'b-2', 'keep', 'ada');
    expect(certification.close(campaign.id)).toEqual(['b-4']);
    expect(service.check('cy', 'read', 'design.md').allowed).toBe(false);
  });

  it('guards HTTP routes, checks written expectations and diffs versions', () => {
    const { service } = acme();
    const check = guard(service, [{ method: 'PUT', path: '/documents/:id', action: 'write', resourceParam: 'id' }]);
    expect(check({ method: 'PUT', path: '/documents/design.md', user: 'eve' })).toEqual({ status: 200 });
    expect(check({ method: 'PUT', path: '/documents/design.md', user: 'bob' })).toEqual({ status: 403, reason: 'no_matching_binding' });
    expect(check({ method: 'PUT', path: '/documents/nope', user: 'bob' })).toMatchObject({ status: 404 });
    const failing = failingExpectations(service.authorizer, parseExpectations('ada may write design.md\ncy may read legal # wrong\nbob may not write design.md'));
    expect(failing.map((result) => `${result.principal} ${result.resource}`)).toEqual(['cy legal']);
    const before = exportPolicy(service.policy);
    service.policy.bind({ role: 'viewer', subject: { kind: 'user', id: 'cy' }, scope: 'sales' });
    expect(diffPolicies(before, exportPolicy(service.policy)).bindings.added).toEqual(['b-5']);
  });
});
