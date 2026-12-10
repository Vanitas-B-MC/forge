/**
 * Bus d'évènements typé.
 *
 * ```ts
 * type Events = { 'player:hit': { damage: number }; 'game:over': void };
 * const bus = new EventBus<Events>();
 * const off = bus.on('player:hit', (e) => console.log(e.damage));
 * bus.emit('player:hit', { damage: 10 });
 * off();
 * ```
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EventMap = Record<string, any>;
export type Listener<T> = (payload: T) => void;

export class EventBus<E extends EventMap = EventMap> {
  private listeners = new Map<keyof E, Set<Listener<never>>>();

  on<K extends keyof E>(type: K, fn: Listener<E[K]>): () => void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn as Listener<never>);
    return () => this.off(type, fn);
  }

  once<K extends keyof E>(type: K, fn: Listener<E[K]>): () => void {
    const off = this.on(type, (payload) => {
      off();
      fn(payload);
    });
    return off;
  }

  off<K extends keyof E>(type: K, fn: Listener<E[K]>): void {
    this.listeners.get(type)?.delete(fn as Listener<never>);
  }

  emit<K extends keyof E>(type: K, ...payload: E[K] extends void ? [] : [E[K]]): void {
    const set = this.listeners.get(type);
    if (!set || set.size === 0) return;
    // Copie : un écouteur peut se désabonner pendant l'émission.
    for (const fn of [...set]) (fn as Listener<unknown>)(payload[0]);
  }

  clear(type?: keyof E): void {
    if (type === undefined) this.listeners.clear();
    else this.listeners.delete(type);
  }
}
