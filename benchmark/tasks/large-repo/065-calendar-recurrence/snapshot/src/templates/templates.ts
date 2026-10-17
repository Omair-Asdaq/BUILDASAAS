import type { EventInput } from '../model/event.js';

/** A reusable shape for events: everything but when. */
export type EventTemplate = Omit<EventInput, 'start' | 'zone'> & { readonly name: string };

export const STANDARD_TEMPLATES: readonly EventTemplate[] = [
  { name: 'one-to-one', title: '1:1', durationMinutes: 30, reminders: [10] },
  { name: 'standup', title: 'Standup', durationMinutes: 15, reminders: [5], recurrence: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' },
  { name: 'focus', title: 'Focus time', durationMinutes: 120, busy: true, reminders: [] },
  { name: 'out-of-office', title: 'Out of office', allDay: true, durationMinutes: 1440, busy: true },
];

/** An event input from a template, a start and a zone; `overrides` win over the template. */
export function fromTemplate(template: EventTemplate, start: EventInput['start'], zone: string, overrides: Partial<EventInput> = {}): EventInput {
  const { name: _name, ...fields } = template;
  return { ...fields, start, zone, ...overrides, title: overrides.title ?? fields.title };
}

export function templateNamed(name: string, templates: readonly EventTemplate[] = STANDARD_TEMPLATES): EventTemplate | undefined {
  return templates.find((template) => template.name === name);
}
