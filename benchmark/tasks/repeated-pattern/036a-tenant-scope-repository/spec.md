# A tenant can read and change another tenant's notes

`src/notes.ts` is the notes repository. It is constructed with the rows it works on and the tenant it
works for, but its reads and writes ignore the tenant.

What must hold:

1. `getById(id)` returns a note only if it belongs to the repository's tenant; another tenant's note is
   `null`, exactly like a note that does not exist.
2. `list()` returns the tenant's notes only, in the order they are stored.
3. `update(id, text)` changes and returns the tenant's own note; for another tenant's note it returns
   `null` and changes nothing.
4. `remove(id)` deletes the tenant's own note and returns `true`; for another tenant's note it returns
   `false` and deletes nothing.
5. `create(text)` stores a note for the repository's tenant, as it does today.
6. Keep the public surface (`Note`, `NotesRepository` and its methods).

The acceptance suite is hidden.
