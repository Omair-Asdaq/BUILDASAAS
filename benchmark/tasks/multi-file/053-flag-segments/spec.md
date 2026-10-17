# Segments: audiences that targeting rules can share

`snapshot/` is our feature-flag service: flags with variations, per-environment targets, rules and
rollouts, an evaluation cache, explanations, an audit log, and export/import of the whole configuration. It
has its own suite (`npm test`), and its README describes the rules.

Every team copies the same conditions ("our beta testers", "EU customers on a paid plan") into rule after
rule, and they drift apart. We want *segments*: named audiences defined once and named by rules.

What must hold after your change:

1. `FlagService` gains these methods:
   - `createSegment(actor, key, definition)`;
   - `updateSegment(actor, key, change)`;
   - `deleteSegment(actor, key)`;
   - `segment(key)`;
   - `segments()`, sorted by key.

   A definition has optional `description`, `conditions` (the same conditions rules use), `included` and
   `excluded` (lists of user keys). An update replaces only the fields it gives. A segment is returned as
   `{ key, description, conditions, included, excluded, version }`, with every field present. `version`
   starts at 1 and goes up by one with every update.
2. A context is in a segment when:
   - its key is in `included`; or
   - its key is not in `excluded`, the segment has at least one condition, and every condition matches.
3. A targeting rule may name segments: `{ id, conditions, segments: ['beta-testers'], serve }`. It matches
   when the context is in every segment it names and matches every condition. A rule needs at least one
   condition or one segment.
4. These refusals throw `FlagError` and change nothing:
   - a segment key that is not a valid key: `invalid_key`;
   - a key already taken: `duplicate_segment`;
   - an invalid condition: `invalid_rule`;
   - a segment that does not exist, whether named, updated, deleted, or named by a rule: `unknown_segment`;
   - deleting a segment that a rule names, in any flag and any environment: `segment_in_use`.
5. A change to a segment applies from the next evaluation.
6. Explaining a match through a rule names the rule's segments first, in its order, then its conditions:
   `on: rule eu-pilot matched (in segment pilot; in segment eu; version gt 3)`.
7. The audit log records `segment_created`, `segment_updated` and `segment_deleted`, with the acting user and
   the segment's key as the subject.
8. Export and import:
   - the exported configuration gains `segments`, sorted by key;
   - importing replaces the segments along with the flags;
   - a document whose rule names a segment the document does not hold is refused with `unknown_segment`;
   - a document without `segments` (exported before this change) imports with no segments.

Everything else is unchanged, and the existing suite keeps passing.
