/**
 * A tiny typed pub/sub. A listener that throws is logged and does not stop the others.
 *
 * Every listener gets every value in the order it was emitted, even when a listener emits from
 * inside its own call: that value waits until the current one has reached every listener. Without
 * the queue, a value emitted mid-delivery would overtake the one being delivered for every listener
 * still to come, and a client that drops patches at or below its cursor would lose the earlier one
 * (#67: launch's `run.updated` overtook the `session.ended` it answers).
 */
export class EventBus<T> {
  private readonly listeners = new Set<(value: T) => void>();
  private readonly queue: T[] = [];
  private delivering = false;

  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(value: T): void {
    this.queue.push(value);
    if (this.delivering) return;
    this.delivering = true;
    try {
      for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift())
        for (const listener of this.listeners) {
          try {
            listener(next);
          } catch (err) {
            console.error('event listener failed', err);
          }
        }
    } finally {
      this.delivering = false;
    }
  }

  get size(): number {
    return this.listeners.size;
  }
}
