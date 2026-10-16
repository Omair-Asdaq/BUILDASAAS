// The known-good implementation, used only by the discriminating-corpus gate. Never shown to an agent.
export type Listener<T> = (payload: T) => void;

interface Registration {
  /** The function the caller registered, which `off` matches. */
  readonly original: Listener<unknown>;
  /** What `emit` calls: the function itself, or the `once` wrapper around it. */
  readonly call: Listener<unknown>;
}

/** A typed event emitter. Listeners run synchronously, in the order they were added. */
export class Emitter<Events extends Record<string, unknown>> {
  private readonly registrations = new Map<keyof Events, Registration[]>();

  on<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    const fn = listener as Listener<unknown>;
    return this.add(event, { original: fn, call: fn });
  }

  once<K extends keyof Events>(event: K, listener: Listener<Events[K]>): () => void {
    const fn = listener as Listener<unknown>;
    let fired = false;
    const registration: Registration = {
      original: fn,
      call: (payload) => {
        if (fired) {
          return;
        }
        fired = true;
        this.remove(event, registration);
        fn(payload);
      },
    };
    return this.add(event, registration);
  }

  off<K extends keyof Events>(event: K, listener: Listener<Events[K]>): void {
    const fn = listener as Listener<unknown>;
    const found = this.registrations.get(event)?.find((registration) => registration.original === fn);
    if (found !== undefined) {
      this.remove(event, found);
    }
  }

  emit<K extends keyof Events>(event: K, payload: Events[K]): void {
    // A copy: the listeners in place when the emit began, whatever they do to the list.
    for (const registration of [...(this.registrations.get(event) ?? [])]) {
      registration.call(payload);
    }
  }

  listenerCount<K extends keyof Events>(event: K): number {
    return this.registrations.get(event)?.length ?? 0;
  }

  private add(event: keyof Events, registration: Registration): () => void {
    const list = this.registrations.get(event) ?? [];
    list.push(registration);
    this.registrations.set(event, list);
    return () => {
      this.remove(event, registration);
    };
  }

  private remove(event: keyof Events, registration: Registration): void {
    const list = this.registrations.get(event);
    if (list === undefined) {
      return;
    }
    const index = list.indexOf(registration);
    if (index >= 0) {
      list.splice(index, 1);
    }
  }
}
