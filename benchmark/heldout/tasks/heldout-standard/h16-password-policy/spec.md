# Password policy

The snapshot is a TypeScript package (`"type": "module"`). Create `src/password.ts` and export:

    export const COMMON_PASSWORDS: readonly string[]
    export function checkPassword(password: string, context: { username: string; email: string }): string[]

`checkPassword` returns every violation's code, in the order listed below, or `[]` when there is none. Length
counts Unicode code points, not UTF-16 units. The rules the acceptance suite checks, exactly:

1. `too-short`: fewer than 12 code points.
2. `too-long`: more than 128 code points.
3. `needs-three-classes`: fewer than three of these four classes appear — a lower-case letter `a`–`z`, an
   upper-case letter `A`–`Z`, a digit `0`–`9`, anything else.
4. `contains-username`: the password contains the username, ignoring case — checked only when the username has at
   least 3 characters.
5. `contains-email-name`: it contains the part of the email before `@`, ignoring case — the same 3-character rule.
6. `repeated-character`: some character appears 4 or more times in a row.
7. `common`: the password, lower-cased, is one of `COMMON_PASSWORDS`, which is exactly
   `["password1234", "qwerty123456", "123456789012", "letmein12345", "iloveyou1234"]`.
