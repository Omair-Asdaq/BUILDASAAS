# A `once` listener makes the next listener miss the event

`snapshot/` is a small typed event emitter: `src/emitter.ts`, its existing suite `src/emitter.test.ts`,
and `README.md`.

The report:

> We subscribe a `once` handler and then two ordinary handlers to `saved`. On the first
> `emit('saved', ...)` the handler right after the `once` one is never called. Separately,
> `off('saved', handler)` does not cancel a pending `once('saved', handler)`: it fires anyway.

What must hold after your change:

1. Each `emit` calls exactly the listeners that were registered for that event when the `emit` began,
   in the order they were added. A listener added during an `emit` is not called by that `emit`; a
   listener removed during an `emit` is still called by that `emit`. Later emits see the change.
2. A `once` listener is called at most once — also when the event is emitted again from inside a
   listener — and it is removed before it is called.
3. `off(event, fn)` removes a listener registered with `on(event, fn)` **or** `once(event, fn)`. If `fn`
   is registered more than once for the event, `off` removes the earliest registration only. The
   function returned by `on` or `once` removes that registration.
4. `listenerCount(event)` counts the registrations still in place.
5. Keep the public API: `Listener`, and `Emitter` with `on`, `once`, `off`, `emit` and `listenerCount`,
   keep their names and signatures, and the existing suite keeps passing.

The hidden acceptance suite is applied after your change. A fix that special-cases its inputs will not
pass it. State which line you changed and why.
