import type { TargetKind } from './policies.js';
import type { Target } from './sla.js';

/** `3h 20m`, `45m`, `2h`: whole minutes, rounded up. */
export function formatMinutes(minutes: number): string {
  const whole = Math.ceil(minutes);
  const hours = Math.floor(whole / 60);
  const rest = whole % 60;
  if (hours === 0) {
    return `${String(rest)}m`;
  }
  return rest === 0 ? `${String(hours)}h` : `${String(hours)}h ${String(rest)}m`;
}

/** `2026-03-17 11:00`, in UTC. */
export function formatTime(time: number): string {
  return new Date(time).toISOString().slice(0, 16).replace('T', ' ');
}

const LABELS: Readonly<Record<TargetKind, string>> = { first_response: 'first response', resolution: 'resolution' };

export function labelOf(kind: TargetKind): string {
  return LABELS[kind];
}

/** `resolution: due 2026-03-17 10:00, 2h left`, `… paused, 6h left`, `… met at …`, or `… breached, was due …`. */
export function describeTarget(target: Target): string {
  const label = labelOf(target.kind);
  const due = target.deadline === null ? 'unknown' : formatTime(target.deadline);
  switch (target.state) {
    case 'active':
      return `${label}: due ${due}, ${formatMinutes(target.remainingMinutes)} left`;
    case 'paused':
      return `${label}: paused, ${formatMinutes(target.remainingMinutes)} left`;
    case 'met':
      return `${label}: met at ${target.achievedAt === null ? due : formatTime(target.achievedAt)}`;
    case 'breached':
      return `${label}: breached, was due ${due}`;
  }
}
