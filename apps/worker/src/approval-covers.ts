/** The fields of a recorded approval that decide whether it covers a request. */
export interface ApprovalLike {
  outcome: string | null;
  actor: string | null;
  operations: readonly string[];
}

/**
 * The approval that covers `operations`, or none. An approval must be granted by a named actor and
 * must name every requested operation — so "approved something" is not "approved this". An empty
 * request is never covered: `every` over an empty list is vacuously true, which would let any
 * approval of any operation authorize a request that names nothing.
 */
export function coveringApproval<T extends ApprovalLike>(
  records: readonly T[],
  operations: readonly string[],
): { approved: true; by: string } | { approved: false; by: null } {
  if (operations.length === 0) {
    return { approved: false, by: null };
  }
  const found = records.find(
    (record) =>
      record.outcome === 'approved' &&
      record.actor !== null &&
      operations.every((operation) => record.operations.includes(operation)),
  );
  return found === undefined || found.actor === null
    ? { approved: false, by: null }
    : { approved: true, by: found.actor };
}
