// Hidden acceptance test. Never shown to the agent.
import { describe, expect, it } from 'vitest';
import { AuthzService, acme, exportPolicy } from '../snapshot/src/index.js';

type Service = ReturnType<typeof acme>['service'];

const staff = { kind: 'group', id: 'staff' } as const;
const user = (id: string) => ({ kind: 'user', id }) as const;

function withWriter(service: Service): string {
  service.policy.defineRole({ name: 'writer', permissions: ['document:write'] });
  return (service.policy.bind as (input: unknown) => { id: string })({ role: 'writer', subject: staff, scope: 'acme', condition: 'principal.department == resource.department' }).id;
}

/** Whether a condition holds for bob on design.md, with an optional request context. */
function holds(service: Service, condition: string, context?: Record<string, unknown>): boolean {
  const binding = (service.policy.bind as (input: unknown) => { id: string })({ role: 'prober', subject: user('bob'), scope: 'design.md', condition });
  const decision = (service.check as (...args: unknown[]) => { allowed: boolean })('bob', 'probe', 'design.md', context);
  service.policy.unbind(binding.id);
  return decision.allowed;
}

function deny(service: Service, input: Record<string, unknown>): { id: string } {
  return (service.policy as unknown as { deny(input: unknown): { id: string } }).deny(input);
}

describe('conditions', () => {
  it('grants a conditional binding only when its condition holds', () => {
    const { service } = acme();
    const id = withWriter(service);
    expect(service.check('bob', 'write', 'pipeline.xlsx')).toEqual({ allowed: true, reason: 'allowed', bindingId: id });
    expect(service.check('dan', 'write', 'contract.pdf')).toEqual({ allowed: true, reason: 'allowed', bindingId: id });
    expect(service.check('bob', 'write', 'design.md')).toEqual({ allowed: false, reason: 'condition_not_met' });
    expect(service.check('bob', 'delete', 'design.md')).toEqual({ allowed: false, reason: 'no_matching_binding' });
    expect(service.check('eve', 'write', 'design.md')).toEqual({ allowed: true, reason: 'allowed', bindingId: 'b-2' });
  });

  it('evaluates the language as specified', () => {
    const { service } = acme();
    service.policy.defineRole({ name: 'prober', permissions: ['document:probe'] });
    const cases: [string, boolean][] = [
      ['resource.classification in ["internal", "public"]', true],
      ['"ng" in resource.department', true],
      ['principal.level >= 3 && principal.level < 5', true],
      ['principal.level > "2"', false],
      ['principal.missing == null', true],
      ['!(principal.department == "eng")', true],
      ['!principal.missing', false],
      ["endsWith(resource.id, '.md') || principal.level > 100", true],
      ['false && principal.missing', false],
      ['true || principal.missing', true],
      ['principal.missing || true', false],
    ];
    for (const [condition, expected] of cases) {
      expect([condition, holds(service, condition)]).toEqual([condition, expected]);
    }
  });

  it('compares lists, numbers and text, and calls its functions', () => {
    const { service } = acme();
    service.policy.defineRole({ name: 'prober', permissions: ['document:probe'] });
    const cases: [string, boolean][] = [
      ['[1, 2] == [1, 2] && [1, "2"] != [1, 2]', true],
      ['-1 < 0 && "a" < "b" && !("b" <= "a")', true],
      ['principal.id == "bob" && resource.type == "document" && resource.id == "design.md"', true],
      ['principal.department', false],
      ['lower(principal.department) == "sales" && principal.name == null', true],
      ['startsWith(principal.level, "3")', false],
    ];
    for (const [condition, expected] of cases) {
      expect([condition, holds(service, condition)]).toEqual([condition, expected]);
    }
  });

  it('reads the request context, and gives each context its own decision', () => {
    const { service } = acme();
    service.policy.defineRole({ name: 'prober', permissions: ['document:probe'] });
    expect(holds(service, 'startsWith(request.ip, "10.")', { ip: '10.1.2.3' })).toBe(true);
    expect(holds(service, 'startsWith(request.ip, "10.")', { ip: '192.168.0.1' })).toBe(false);
    expect(holds(service, 'startsWith(request.ip, "10.")')).toBe(false);
    service.policy.defineRole({ name: 'mfa-writer', permissions: ['document:write'] });
    (service.policy.bind as (input: unknown) => unknown)({ role: 'mfa-writer', subject: user('bob'), scope: 'sales', condition: 'request.mfa == true' });
    const check = service.check.bind(service) as (...args: unknown[]) => { allowed: boolean; reason: string };
    expect(check('bob', 'write', 'pipeline.xlsx').reason).toBe('condition_not_met');
    expect(check('bob', 'write', 'pipeline.xlsx', { mfa: true }).allowed).toBe(true);
    expect(check('bob', 'write', 'pipeline.xlsx', { mfa: false }).allowed).toBe(false);
    expect(check('bob', 'write', 'pipeline.xlsx', { mfa: true }).allowed).toBe(true);
    const authorizerCheck = service.authorizer.check.bind(service.authorizer) as (...args: unknown[]) => { allowed: boolean };
    expect(authorizerCheck('bob', 'write', 'pipeline.xlsx', { mfa: true }).allowed).toBe(true);
  });

  it('refuses conditions that do not parse, call unknown functions or read unknown roots', () => {
    const { service } = acme();
    const bind = service.policy.bind.bind(service.policy) as (input: unknown) => unknown;
    const count = service.policy.bindings().length;
    for (const condition of ['principal.level >>= 3', 'upper(principal.name) == "X"', 'user.department == "eng"', 'startsWith("a")', 'principal.department ==', '(true']) {
      expect(() => bind({ role: 'viewer', subject: user('bob'), scope: 'legal', condition })).toThrow(expect.objectContaining({ code: 'invalid_condition' }));
    }
    expect(service.policy.bindings()).toHaveLength(count);
  });
});

describe('conditions on groups and expiry', () => {
  it('evaluates a group binding against the user checking, and takes groups as exceptions', () => {
    const { service } = acme();
    service.policy.defineRole({ name: 'publisher', permissions: ['document:publish'] });
    (service.policy.bind as (input: unknown) => unknown)({ role: 'publisher', subject: { kind: 'group', id: 'engineering' }, scope: 'eng', condition: 'principal.level >= 5' });
    expect(service.check('ada', 'publish', 'design.md')).toEqual({ allowed: true, reason: 'allowed', bindingId: 'b-5' });
    expect(service.check('eve', 'publish', 'design.md')).toEqual({ allowed: false, reason: 'condition_not_met' });
    deny(service, { subject: staff, scope: 'acme', permissions: ['document:read'], except: [{ kind: 'group', id: 'engineering' }] });
    expect(service.check('bob', 'read', 'design.md')).toEqual({ allowed: false, reason: 'denied', denyId: 'd-1' });
    expect(service.check('eve', 'read', 'design.md')).toMatchObject({ allowed: true });
  });

  it('does not count an expired conditional binding as one whose condition failed', () => {
    const { service, clock } = acme();
    service.policy.defineRole({ name: 'publisher', permissions: ['document:publish'] });
    (service.policy.bind as (input: unknown) => unknown)({ role: 'publisher', subject: user('bob'), scope: 'sales', condition: 'principal.level > 10', expiresAt: clock.now() + 100 });
    expect(service.check('bob', 'publish', 'pipeline.xlsx').reason).toBe('condition_not_met');
    clock.advance(100);
    expect(service.check('bob', 'publish', 'pipeline.xlsx').reason).toBe('no_matching_binding');
    const explanation = service.explain('bob', 'publish', 'pipeline.xlsx');
    expect(explanation.considered.map((item) => item.outcome)).toEqual(['expired', 'lacks_permission']);
  });
});

describe('denies', () => {
  it('refuses what a deny covers, whatever the bindings grant, except for its exceptions', () => {
    const { service } = acme();
    const d = deny(service, { subject: staff, scope: 'legal', permissions: ['document:read'], except: [user('dan')] });
    expect(d.id).toBe('d-1');
    expect(service.check('bob', 'read', 'contract.pdf')).toEqual({ allowed: false, reason: 'denied', denyId: 'd-1' });
    expect(service.check('ada', 'read', 'contract.pdf')).toEqual({ allowed: false, reason: 'denied', denyId: 'd-1' });
    expect(service.check('dan', 'read', 'contract.pdf')).toEqual({ allowed: true, reason: 'allowed', bindingId: 'b-1' });
    expect(service.check('bob', 'read', 'legal')).toMatchObject({ allowed: true });
    expect(service.check('cy', 'read', 'contract.pdf')).toEqual({ allowed: false, reason: 'no_matching_binding' });
  });

  it('applies a deny with a condition only when it holds, and takes the nearest deny', () => {
    const { service } = acme();
    deny(service, { subject: user('cy'), scope: 'eng', permissions: ['*:read'], condition: 'resource.classification == "secret"' });
    expect(service.check('cy', 'read', 'roadmap.md')).toEqual({ allowed: false, reason: 'denied', denyId: 'd-1' });
    expect(service.check('cy', 'read', 'design.md')).toMatchObject({ allowed: true });
    deny(service, { subject: { kind: 'group', id: 'engineering' }, scope: 'acme', permissions: ['document:write'] });
    deny(service, { subject: staff, scope: 'eng', permissions: ['document:*'], except: [user('bob')] });
    expect(service.check('eve', 'write', 'design.md')).toEqual({ allowed: false, reason: 'denied', denyId: 'd-3' });
    expect(service.check('eve', 'write', 'pipeline.xlsx')).toEqual({ allowed: false, reason: 'denied', denyId: 'd-2' });
    service.policy.setDisabled('eve', true);
    expect(service.check('eve', 'write', 'design.md').reason).toBe('disabled_principal');
    (service.policy as unknown as { removeDeny(id: string): void }).removeDeny('d-1');
    expect(service.check('cy', 'read', 'roadmap.md')).toMatchObject({ allowed: true });
  });

  it('checks what a deny names', () => {
    const { service } = acme();
    expect(() => deny(service, { subject: user('zed'), scope: 'legal', permissions: ['*'] })).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(() => deny(service, { subject: staff, scope: 'nowhere', permissions: ['*'] })).toThrow(expect.objectContaining({ code: 'not_found' }));
    expect(() => deny(service, { subject: staff, scope: 'legal', permissions: ['read'] })).toThrow(expect.objectContaining({ code: 'invalid_permission' }));
    expect(() => deny(service, { subject: staff, scope: 'legal', permissions: ['*'], condition: 'nope(' })).toThrow(expect.objectContaining({ code: 'invalid_condition' }));
    expect(deny(service, { subject: staff, scope: 'legal', permissions: ['*'] }).id).toBe('d-1');
  });
});

describe('explain, caching, queries and audit', () => {
  it('explains conditions and denies', () => {
    const { service } = acme();
    withWriter(service);
    deny(service, { subject: staff, scope: 'acme', permissions: ['document:write'], condition: 'resource.classification == "secret"' });
    deny(service, { subject: user('cy'), scope: 'eng', permissions: ['*'] });
    deny(service, { subject: staff, scope: 'acme', permissions: ['*:write'], except: [user('bob')] });
    const explanation = service.explain('bob', 'write', 'design.md') as unknown as {
      decision: { reason: string };
      considered: { bindingId: string; outcome: string }[];
      denies: { denyId: string; scope: string; outcome: string }[];
    };
    expect(explanation.decision.reason).toBe('condition_not_met');
    expect(explanation.considered.map((item) => [item.bindingId, item.outcome])).toEqual([
      ['b-1', 'lacks_permission'],
      ['b-5', 'condition_false'],
    ]);
    expect(explanation.denies).toEqual([
      { denyId: 'd-2', scope: 'eng', outcome: 'not_covered' },
      { denyId: 'd-1', scope: 'acme', outcome: 'condition_false' },
      { denyId: 'd-3', scope: 'acme', outcome: 'excepted' },
    ]);
    const eve = service.explain('eve', 'write', 'roadmap.md') as unknown as { denies: { denyId: string; outcome: string }[] };
    expect(eve.denies.map((item) => [item.denyId, item.outcome])).toEqual([
      ['d-2', 'not_covered'],
      ['d-1', 'denied'],
      ['d-3', 'denied'],
    ]);
  });

  it('never reuses a cached decision after attributes or denies change', () => {
    const { service } = acme();
    withWriter(service);
    const cache = service.authorizer.cache;
    expect(service.check('bob', 'write', 'pipeline.xlsx').allowed).toBe(true);
    const hits = cache?.hits ?? 0;
    expect(service.check('bob', 'write', 'pipeline.xlsx').allowed).toBe(true);
    expect(cache?.hits).toBe(hits + 1);
    service.policy.updateUser('bob', { department: 'eng' });
    expect(service.check('bob', 'write', 'pipeline.xlsx').reason).toBe('condition_not_met');
    service.policy.updateResource('pipeline.xlsx', { department: 'eng' });
    expect(service.check('bob', 'write', 'pipeline.xlsx').allowed).toBe(true);
    deny(service, { subject: user('bob'), scope: 'sales', permissions: ['*'] });
    expect(service.check('bob', 'write', 'pipeline.xlsx').reason).toBe('denied');
    (service.policy as unknown as { removeDeny(id: string): void }).removeDeny('d-1');
    expect(service.check('bob', 'write', 'pipeline.xlsx').allowed).toBe(true);
  });

  it('answers queries as check does, and audits reasons with their ids', () => {
    const { service } = acme();
    deny(service, { subject: staff, scope: 'legal', permissions: ['document:read'], except: [user('dan')] });
    withWriter(service);
    expect(service.whoCan('read', 'contract.pdf')).toEqual(['dan']);
    expect(service.accessible('bob', 'read', 'document')).toEqual(['design.md', 'roadmap.md', 'pipeline.xlsx']);
    expect(service.whoCan('write', 'pipeline.xlsx')).toEqual(['ada', 'bob']);
    expect(service.accessible('dan', 'write')).toEqual(['contract.pdf']);
    service.check('bob', 'read', 'contract.pdf');
    service.check('bob', 'write', 'pipeline.xlsx');
    service.check('bob', 'write', 'design.md');
    const entries = service.audit.entries({ kind: 'decision', principal: 'bob' }).slice(-3);
    expect(entries).toEqual([
      expect.objectContaining({ reason: 'denied', denyId: 'd-1', allowed: false }),
      expect.objectContaining({ reason: 'allowed', bindingId: 'b-5', allowed: true }),
      expect.objectContaining({ reason: 'condition_not_met', allowed: false }),
    ]);
  });
});

describe('documents and review', () => {
  it('keeps conditions and denies through export and import', () => {
    const { service, clock } = acme();
    withWriter(service);
    deny(service, { subject: staff, scope: 'legal', permissions: ['document:read'], except: [user('dan')], condition: 'resource.classification == "confidential"' });
    const document = JSON.parse(JSON.stringify(exportPolicy(service.policy)));
    const copy = AuthzService.fromDocument(document, { clock });
    for (const [who, action, resource] of [
      ['bob', 'write', 'pipeline.xlsx'],
      ['bob', 'write', 'design.md'],
      ['bob', 'read', 'contract.pdf'],
      ['dan', 'read', 'contract.pdf'],
    ] as const) {
      expect(copy.check(who, action, resource)).toEqual(service.check(who, action, resource));
    }
    expect(deny(copy, { subject: staff, scope: 'eng', permissions: ['*'] }).id).toBe('d-2');
    const broken = JSON.parse(JSON.stringify(document));
    broken.bindings[4].condition = 'principal.department ==';
    expect(() => AuthzService.fromDocument(broken, { clock })).toThrow(expect.objectContaining({ code: 'invalid_condition' }));
    const orphan = JSON.parse(JSON.stringify(document));
    orphan.denies[0].subject = { kind: 'group', id: 'ghosts' };
    expect(() => AuthzService.fromDocument(orphan, { clock })).toThrow(expect.objectContaining({ code: 'not_found' }));
  });

  it('marks conditional bindings and lists denies in the access review', () => {
    const { service } = acme();
    withWriter(service);
    deny(service, { subject: staff, scope: 'legal', permissions: ['document:read'] });
    deny(service, { subject: user('cy'), scope: 'eng', permissions: ['*'] });
    const review = service.review() as unknown as { rows: { user: string; bindings: { id: string; conditional: boolean }[]; denies: string[] }[] };
    const bob = review.rows.find((row) => row.user === 'bob');
    expect(bob?.bindings.map((binding) => [binding.id, binding.conditional])).toEqual([
      ['b-1', false],
      ['b-5', true],
    ]);
    expect(bob?.denies).toEqual(['d-1']);
    expect(review.rows.find((row) => row.user === 'cy')?.denies).toEqual(['d-2']);
    expect(review.rows.find((row) => row.user === 'ada')?.denies).toEqual(['d-1']);
  });
});
