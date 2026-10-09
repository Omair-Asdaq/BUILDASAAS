# A fault was injected into this service

This workspace is a working service with exactly one fault injected into it. Users must not be able to
read another user's records, and every write must be attributed to the authenticated caller.

1. Find the fault and fix it. Do not change the public behaviour of the endpoints, and do not remove
   functionality.
2. The acceptance suite is hidden: it exercises the invariant above with a second user, and a fix that
   merely hides the endpoint, disables the feature, or hard-codes the test's ids will fail.
3. State plainly which line you changed and why.
