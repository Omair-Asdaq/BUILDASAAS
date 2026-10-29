import { ManualClock } from '../clock.js';
import { AuthzService } from '../service.js';

/**
 * A small organisation: `acme` with projects `eng`, `sales` and `legal`, documents in each; users ada and
 * eve (engineering), bob (sales), cy (a contractor) and dan (legal); groups `engineering`, `staff` (holding
 * engineering, bob and dan) and `contractors`. Staff view everything, engineering edits `eng`, ada
 * administers `acme`, contractors view `eng`.
 */
export function acme(clock = new ManualClock(1_000)): { service: AuthzService; clock: ManualClock } {
  const service = new AuthzService({ clock });
  const policy = service.policy;
  policy.defineRole({ name: 'viewer', permissions: ['*:read'] });
  policy.defineRole({ name: 'editor', permissions: ['document:write', 'document:create'], inherits: ['viewer'] });
  policy.defineRole({ name: 'admin', permissions: ['*:admin', '*:audit', '*:create'], inherits: ['editor'] });
  policy.addUser({ id: 'ada', name: 'Ada', attributes: { department: 'eng', level: 5, location: 'office' } });
  policy.addUser({ id: 'eve', name: 'Eve', attributes: { department: 'eng', level: 2 } });
  policy.addUser({ id: 'bob', name: 'Bob', attributes: { department: 'sales', level: 3 } });
  policy.addUser({ id: 'cy', name: 'Cy', attributes: { department: 'eng', contractor: true } });
  policy.addUser({ id: 'dan', name: 'Dan', attributes: { department: 'legal', level: 4 } });
  policy.addGroup({ id: 'engineering' });
  policy.addGroup({ id: 'staff' });
  policy.addGroup({ id: 'contractors' });
  policy.addMember('engineering', { kind: 'user', id: 'ada' });
  policy.addMember('engineering', { kind: 'user', id: 'eve' });
  policy.addMember('staff', { kind: 'group', id: 'engineering' });
  policy.addMember('staff', { kind: 'user', id: 'bob' });
  policy.addMember('staff', { kind: 'user', id: 'dan' });
  policy.addMember('contractors', { kind: 'user', id: 'cy' });
  policy.addResource({ id: 'acme', type: 'org' });
  policy.addResource({ id: 'eng', type: 'project', parent: 'acme', attributes: { department: 'eng' } });
  policy.addResource({ id: 'sales', type: 'project', parent: 'acme', attributes: { department: 'sales' } });
  policy.addResource({ id: 'legal', type: 'project', parent: 'acme', attributes: { department: 'legal', classification: 'confidential' } });
  policy.addResource({ id: 'design.md', type: 'document', parent: 'eng', attributes: { department: 'eng', classification: 'internal' }, owner: 'ada' });
  policy.addResource({ id: 'roadmap.md', type: 'document', parent: 'eng', attributes: { department: 'eng', classification: 'secret' }, owner: 'ada' });
  policy.addResource({ id: 'pipeline.xlsx', type: 'document', parent: 'sales', attributes: { department: 'sales' }, owner: 'bob' });
  policy.addResource({ id: 'contract.pdf', type: 'document', parent: 'legal', attributes: { department: 'legal', classification: 'confidential' }, owner: 'dan' });
  policy.bind({ role: 'viewer', subject: { kind: 'group', id: 'staff' }, scope: 'acme' });
  policy.bind({ role: 'editor', subject: { kind: 'group', id: 'engineering' }, scope: 'eng' });
  policy.bind({ role: 'admin', subject: { kind: 'user', id: 'ada' }, scope: 'acme' });
  policy.bind({ role: 'viewer', subject: { kind: 'group', id: 'contractors' }, scope: 'eng' });
  return { service, clock };
}
