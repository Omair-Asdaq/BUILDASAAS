/**
 * The nodes that lie on a cycle: every node of a strongly connected component with more than one node, and
 * every node with an edge to itself. Tarjan's algorithm, run with an explicit stack so a long chain of
 * references cannot overflow the call stack.
 */
export function cycleNodes(nodes: Iterable<string>, edges: (node: string) => readonly string[]): Set<string> {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const out = new Set<string>();
  let counter = 0;

  for (const root of nodes) {
    if (index.has(root)) {
      continue;
    }
    const work: { node: string; next: number }[] = [{ node: root, next: 0 }];
    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);
    while (work.length > 0) {
      const frame = work[work.length - 1] as { node: string; next: number };
      const targets = edges(frame.node);
      if (frame.next < targets.length) {
        const target = targets[frame.next] as string;
        frame.next += 1;
        if (!index.has(target)) {
          index.set(target, counter);
          low.set(target, counter);
          counter += 1;
          stack.push(target);
          onStack.add(target);
          work.push({ node: target, next: 0 });
        } else if (onStack.has(target)) {
          low.set(frame.node, Math.min(low.get(frame.node) as number, index.get(target) as number));
        }
        continue;
      }
      work.pop();
      const parent = work[work.length - 1];
      if (parent !== undefined) {
        low.set(parent.node, Math.min(low.get(parent.node) as number, low.get(frame.node) as number));
      }
      if (low.get(frame.node) === index.get(frame.node)) {
        const component: string[] = [];
        for (;;) {
          const member = stack.pop() as string;
          onStack.delete(member);
          component.push(member);
          if (member === frame.node) {
            break;
          }
        }
        if (component.length > 1 || targets.includes(frame.node)) {
          for (const member of component) {
            out.add(member);
          }
        }
      }
    }
  }
  return out;
}
