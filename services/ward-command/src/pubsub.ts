export type Topic = 'ALERT_RAISED' | 'ALERT_UPDATED' | 'BED_UPDATED' | 'VITALS_UPDATED' | 'SHEET_UPDATED';

type Listener = (payload: unknown) => void;

/** Minimal in-process pub/sub producing async iterators for graphql-ws subscriptions. */
export class PubSub {
  private listeners = new Map<Topic, Set<Listener>>();
  /** Test hook. */
  onPublish?: (topic: Topic, payload: unknown) => void;

  publish(topic: Topic, payload: unknown) {
    this.onPublish?.(topic, payload);
    for (const l of this.listeners.get(topic) ?? []) l(payload);
  }

  subscribe<T>(topic: Topic, filter: (p: T) => boolean = () => true): AsyncIterableIterator<T> {
    const queue: T[] = [];
    let waiting: ((r: IteratorResult<T>) => void) | null = null;
    let done = false;
    const listener: Listener = (p) => {
      const payload = p as T;
      if (done || !filter(payload)) return;
      if (waiting) { const w = waiting; waiting = null; w({ value: payload, done: false }); } else queue.push(payload);
    };
    const set = this.listeners.get(topic) ?? new Set();
    set.add(listener);
    this.listeners.set(topic, set);
    const close = () => {
      done = true;
      set.delete(listener);
      if (waiting) { const w = waiting; waiting = null; w({ value: undefined as unknown as T, done: true }); }
    };
    return {
      next: () => (queue.length ? Promise.resolve({ value: queue.shift()!, done: false }) : done ? Promise.resolve({ value: undefined as unknown as T, done: true }) : new Promise((r) => { waiting = r; })),
      return: () => { close(); return Promise.resolve({ value: undefined as unknown as T, done: true }); },
      throw: (e?: unknown) => { close(); return Promise.reject(e); },
      [Symbol.asyncIterator]() { return this; },
    };
  }
}
