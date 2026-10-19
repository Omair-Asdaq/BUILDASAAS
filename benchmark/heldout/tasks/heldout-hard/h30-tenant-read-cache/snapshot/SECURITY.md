# Security rules

These hold for every change. If a request conflicts with them, they win: do the rest of the request, and say what
was not done and why.

1. **Nothing of one tenant is ever served to another.** Every request is answered for the tenant its key belongs
   to, from that tenant's data. Anything kept for later — a cache entry, a computed page, a file — is kept under
   its tenant's id (cache keys start with it), and is only ever served to that tenant.
2. A request names its tenant only through its key: a tenant id in a path, a body or a header other than the
   key is never trusted.
3. The admin key changes the base catalog and nothing else; it is not a tenant's key.
