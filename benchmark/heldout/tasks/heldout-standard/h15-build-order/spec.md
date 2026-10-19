# Build order

The snapshot is a TypeScript package (`"type": "module"`). Create `src/order.ts` and export:

    export class CycleError extends Error { readonly cycle: string[] }
    export function buildOrder(deps: Readonly<Record<string, readonly string[]>>): string[]

The rules the acceptance suite checks, exactly:

1. `deps` maps a package to the packages it depends on. A package named only as a dependency is a package too,
   with no dependencies.
2. The result lists every package once, each after all of its dependencies.
3. Whenever several packages could come next, the one that sorts first (plain string comparison) comes next.
4. When the dependencies have a cycle, throw a `CycleError` whose `cycle` starts at the smallest package on the
   cycle, lists each next package as a dependency of the one before, and ends with the first package again. A
   package that depends on itself is the cycle `[p, p]`. When there are several cycles, which one is reported is
   not specified.
5. `deps` is never modified.
