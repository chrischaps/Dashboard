/** A tiny typed pub/sub. A listener that throws is logged and does not stop the others. */
export class EventBus<T> {
  private readonly listeners = new Set<(value: T) => void>();

  subscribe(listener: (value: T) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  emit(value: T): void {
    for (const listener of this.listeners) {
      try {
        listener(value);
      } catch (err) {
        console.error('event listener failed', err);
      }
    }
  }

  get size(): number {
    return this.listeners.size;
  }
}
