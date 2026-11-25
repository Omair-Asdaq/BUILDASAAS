# WWW-Authenticate trailing white-space with empty parameters

This snapshot is a verbatim extraction of `WWWAuthenticate` from `src/werkzeug/datastructures/auth.py` at
the verified broken revision. The small harness above the class supplies the header helpers it calls and
the `CallbackDict` mutation hook; it is not the code under test.

- Issue: https://github.com/pallets/werkzeug/issues/3127
- Broken revision: `795f4eaf6ef1fdc2fd1d7114c61ad384ede4322c`
- Fixed revision: `dafe7f1e37cf78cc7f11a9706c62a23e0dba9010`
- Licence: BSD-3-Clause (see LICENSE.upstream)
