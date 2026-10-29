import type { Attributes } from '../attributes.js';
import { sameAttributes } from '../attributes.js';
import type { Policy } from '../store/policy.js';

/** One person as the HR system knows them. */
export interface DirectoryRecord {
  readonly id: string;
  readonly name: string;
  readonly attributes: Attributes;
  /** Groups the person should be a direct member of. */
  readonly groups: readonly string[];
}

export interface SyncReport {
  readonly added: string[];
  readonly updated: string[];
  readonly disabled: string[];
  readonly enabled: string[];
  readonly joined: { user: string; group: string }[];
  readonly left: { user: string; group: string }[];
}

/**
 * Makes the directory match an HR feed: new people are added, changed attributes are updated, people
 * missing from the feed are disabled (not removed: their history matters), returning people are enabled, and
 * direct memberships of the groups the feed manages follow it. Groups the feed names must exist.
 */
export function syncDirectory(policy: Policy, records: readonly DirectoryRecord[], managedGroups: readonly string[]): SyncReport {
  const report: SyncReport = { added: [], updated: [], disabled: [], enabled: [], joined: [], left: [] };
  const seen = new Set<string>();
  for (const record of records) {
    seen.add(record.id);
    if (!policy.directory.hasUser(record.id)) {
      policy.addUser({ id: record.id, name: record.name, attributes: record.attributes });
      report.added.push(record.id);
    } else {
      const user = policy.directory.user(record.id);
      if (!sameAttributes(user.attributes, record.attributes)) {
        const removed = Object.fromEntries(Object.keys(user.attributes).filter((name) => !(name in record.attributes)).map((name) => [name, null]));
        policy.updateUser(record.id, { ...removed, ...record.attributes });
        report.updated.push(record.id);
      }
      if (user.disabled) {
        policy.setDisabled(record.id, false);
        report.enabled.push(record.id);
      }
    }
    for (const group of managedGroups) {
      const member = policy.directory.group(group).members.some((m) => m.kind === 'user' && m.id === record.id);
      const wanted = record.groups.includes(group);
      if (wanted && !member) {
        policy.addMember(group, { kind: 'user', id: record.id });
        report.joined.push({ user: record.id, group });
      } else if (!wanted && member) {
        policy.removeMember(group, { kind: 'user', id: record.id });
        report.left.push({ user: record.id, group });
      }
    }
  }
  for (const user of policy.directory.users()) {
    if (!seen.has(user.id) && !user.disabled) {
      policy.setDisabled(user.id, true);
      report.disabled.push(user.id);
    }
  }
  return report;
}

/** Records from CSV with a header `id,name,<attribute>...,groups`; groups are separated by `;`. */
export function recordsFromCsv(text: string): DirectoryRecord[] {
  const [header, ...rows] = text.trim().split(/\r?\n/);
  const columns = (header ?? '').split(',').map((column) => column.trim());
  return rows
    .filter((row) => row.trim() !== '')
    .map((row) => {
      const cells = row.split(',').map((cell) => cell.trim());
      const value = (name: string) => cells[columns.indexOf(name)] ?? '';
      const attributes: Record<string, string | number | boolean> = {};
      for (const column of columns) {
        if (column === 'id' || column === 'name' || column === 'groups') {
          continue;
        }
        const raw = value(column);
        if (raw === '') {
          continue;
        }
        attributes[column] = raw === 'true' ? true : raw === 'false' ? false : /^-?\d+(\.\d+)?$/.test(raw) ? Number(raw) : raw;
      }
      return { id: value('id'), name: value('name') || value('id'), attributes, groups: value('groups').split(';').map((g) => g.trim()).filter(Boolean) };
    });
}
