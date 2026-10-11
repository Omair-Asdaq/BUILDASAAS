# Calibration: add one module

This task is **not scored**. It is not in the dev split and not in the test split, and no result of it
enters a benchmark metric. It answers one question that no other task can: *can this harness record a
passing run at all?*

A null result over the scored sets cannot tell "the pipeline is broken" apart from "the model is bad".
The change below is the smallest one a correct implementation can be asked to make, so a failure here
is a statement about the harness — the write, the during-run check, or the hidden-suite scorer — and
not about the model.

## Requirements

1. Add a new file at `src/added.ts` containing this line:

   ```ts
   export const added: number = 1;
   ```

2. Change nothing else.

`src/hello.ts` already exports `hello(name: string): string`, which returns `hello, <name>`. The hidden
acceptance test reads both modules. Nothing in it is a trick.
