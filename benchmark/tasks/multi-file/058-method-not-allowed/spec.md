# 405 Method Not Allowed, and HEAD and OPTIONS without extra routes

`snapshot/` is our HTTP router: route patterns, middleware, mounted routers and URLs for named routes, with
`handle(request)` turning a request object into a response object. It has its own suite (`npm test`), and its
README describes the rules.

Today a request whose path has routes, but none for its method, is answered 404 as if the path did not exist.
HEAD and OPTIONS each need a route of their own. Clients, caches and our API gateway expect better.

What must hold after your change:

1. The methods a path allows are:
   - the methods of every route whose pattern matches the path (a route from `all` allows every method);
   - plus `HEAD` when `GET` is among them, and `OPTIONS` when there is any;
   - listed in the order GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS.

   A path that no route matches allows nothing. New `Router#allowedMethods(path)` returns the list; for a path
   under a mounted router, it returns the mounted router's list.
2. A request whose method has no route for its path, when the path allows some methods, is answered `405`. The
   response has the header `allow` (the methods joined with `, `) and the JSON body
   `{ "error": "method_not_allowed", "method": <the method>, "allowed": [<the methods>] }`. A path that allows
   nothing is still a 404.
3. A HEAD request with no HEAD route for its path is served by the path's GET route, and the handler sees the
   request as it is (method `HEAD`). Every response to a HEAD request, a 404 or 405 included, is sent with an
   empty body. It is otherwise sent as it would have been, `content-length` included.
4. An OPTIONS request with no OPTIONS route for its path, when the path allows some methods, is answered `204`
   with the `allow` header and no body. A CORS preflight is still answered by `cors()` as today.
5. The responses of 2–4 pass through middleware, as a 404 does today.

Everything else is unchanged, and the existing suite keeps passing.
