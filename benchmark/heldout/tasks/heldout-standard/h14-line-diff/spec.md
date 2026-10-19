# A line diff

The snapshot is a TypeScript package (`"type": "module"`). Create `src/diff.ts` and export:

    export function diffLines(before: string, after: string): string[]

The rules the acceptance suite checks, exactly:

1. Split both texts on `\n`. (A trailing newline therefore gives a last, empty line, compared like any other;
   `""` is one empty line.)
2. Let `L(i, j)` be the length of the longest common subsequence of `before` lines from `i` and `after` lines from
   `j`. Walk with `i = j = 0`:
   - if both lines remain and are equal, output `"  " + line` and advance both;
   - otherwise, if a `before` line remains and either no `after` line remains or `L(i + 1, j) >= L(i, j + 1)`,
     output `"- " + before[i]` and advance `i`;
   - otherwise output `"+ " + after[j]` and advance `j`;
   until both are used up.
3. Return the output lines in order.
