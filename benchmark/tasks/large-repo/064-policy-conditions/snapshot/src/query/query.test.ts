import { describe, expect, it } from 'vitest';
import { exportPolicy } from '../io/document.js';
import { AuthzService } from '../service.js';
import { acme } from '../testing/fixtures.js';
import { metricsOf } from '../observability/metrics.js';
import { sharingOf } from '../reports/sharing.js';
import { findResources, findUsers } from '../search/search.js';
import { accessMatrix } from './matrix.js';
import { compareAccess } from './compare.js';

describe('queries and reports', () => {
  it('lists what a user may reach and who may reach a resource', () => {
    const { service } = acme();
    expect(service.accessible('cy', 'read')).toEqual(['eng', 'design.md', 'roadmap.md']);
    expect(service.accessible('bob', 'read', 'document')).toEqual(['design.md', 'roadmap.md', 'pipeline.xlsx', 'contract.pdf']);
    expect(service.whoCan('write', 'roadmap.md')).toEqual(['ada', 'eve']);
    expect(service.whoCan('admin', 'legal')).toEqual(['ada']);
  });

  it('builds a matrix and compares users', () => {
    const { service } = acme();
    const matrix = accessMatrix(service.authorizer, ['bob', 'cy'], ['eng', 'legal'], ['read']);
    expect(matrix).toEqual({ bob: { eng: { read: true }, legal: { read: true } }, cy: { eng: { read: true }, legal: { read: false } } });
    expect(compareAccess(service.authorizer, 'eve', 'bob', ['write']).map((d) => d.resource)).toEqual(['design.md', 'roadmap.md']);
  });

  it('round-trips a policy through its document, ids and decisions included', () => {
    const { service, clock } = acme();
    const copy = AuthzService.fromDocument(JSON.parse(JSON.stringify(exportPolicy(service.policy))), { clock });
    for (const [user, action, resource] of [
      ['ada', 'write', 'design.md'],
      ['cy', 'read', 'legal'],
      ['bob', 'read', 'contract.pdf'],
    ] as const) {
      expect(copy.check(user, action, resource)).toEqual(service.check(user, action, resource));
    }
    expect(copy.policy.bind({ role: 'viewer', subject: { kind: 'user', id: 'cy' }, scope: 'legal' }).id).toBe('b-5');
  });

  it('searches by attributes, reports sharing and counts', () => {
    const { service, clock } = acme();
    expect(findUsers(service.policy, { department: 'eng' }).map((user) => user.id)).toEqual(['ada', 'cy', 'eve']);
    expect(findUsers(service.policy, { department: ['sales', 'legal'] }, 'b').map((user) => user.id)).toEqual(['bob']);
    expect(findResources(service.policy, { classification: 'secret' }, 'document').map((resource) => resource.id)).toEqual(['roadmap.md']);
    expect(sharingOf(service.policy, clock, 'design.md').map((line) => `${line.role}:${line.subject}:${line.from}`)).toEqual([
      'editor:group:engineering:eng',
      'viewer:group:contractors:eng',
      'viewer:group:staff:acme',
      'admin:user:ada:acme',
    ]);
    service.check('bob', 'read', 'acme');
    expect(metricsOf(service)).toMatchObject({ users: 5, groups: 3, resources: 8, bindings: 4, auditEntries: expect.any(Number) });
  });

  it('reviews access and lints the policy', () => {
    const { service, clock } = acme();
    service.policy.bind({ role: 'viewer', subject: { kind: 'user', id: 'dan' }, scope: 'legal', expiresAt: clock.now() + 10 });
    clock.advance(10);
    const review = service.review();
    expect(review.rows.find((row) => row.user === 'cy')).toMatchObject({ user: 'cy', bindings: [{ id: 'b-4', role: 'viewer', scope: 'eng', via: 'contractors' }] });
    expect(review.expired).toEqual(['b-5']);
    expect(service.lint().map((warning) => warning.code)).toContain('expired_binding');
  });
});
