# typed-emitter

`new Emitter<Events>()`, where `Events` maps each event name to its payload type.

- `on(event, fn)` adds a listener and returns a function that removes it.
- `once(event, fn)` adds a listener that is removed the first time it runs.
- `off(event, fn)` removes a listener.
- `emit(event, payload)` calls the event's listeners synchronously, in the order they were added.
- `listenerCount(event)` is the number of listeners in place.
