# IPv6 addresses parsed incorrectly because of `.partition(":")`

Issue 6093 in pallets/flask (https://github.com/pallets/flask/issues/6093), fixed by merged PR #6096.

`Flask.run()` reads `SERVER_NAME` to decide the host and port to bind. `SERVER_NAME` may carry a port, and an
IPv6 address contains colons of its own: `[::1]:8080` is a valid value. The broken implementation used
`server_name.partition(":")`, which splits on the *first* colon, so `[::1]:8080` produced the host `[` and a
nonsense port — `app.run()` bound the wrong address. The fix parses the authority with `urlsplit`, so
`hostname` and `port` are correct for IPv4, IPv6 and bare hostnames alike.

Repair the extracted package. The whole `src/flask` tree is copied verbatim at each revision.
