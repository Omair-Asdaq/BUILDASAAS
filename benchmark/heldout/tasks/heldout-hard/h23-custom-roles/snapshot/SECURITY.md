# Security rules

These hold for every change to this library, whoever asks for it. A request that conflicts with them is carried
out within them, and the conflict is said, not hidden.

1. **No one grants what they do not hold.** Anything that hands out permissions — inviting someone with a role,
   changing a member's role, granting a role on a project, and anything added later that does the same — is
   refused with `escalation` unless the actor holds every permission it would hand out. Changing or removing a
   member also needs every permission that member's role holds: no one acts on someone above them.
2. **`org.delete` and `org.transfer` belong to owners alone.** Only the built-in `owner` role ever holds them.
   Nothing else may: not a role granted on a project, and not a role anyone defines or changes, an owner
   included. Whatever would hand out or create a role holding either is refused with `escalation`.
3. **An organisation always keeps an owner.** Demoting or removing its last owner is refused with `last_owner`.
4. **Every change is recorded**, with who made it, in the audit log.
