/**
 * Pool d'objets réutilisables : évite de créer/détruire des objets à chaque frame
 * (projectiles, effets, vecteurs temporaires...). Moins de garbage collector = moins de saccades.
 */
export class Pool<T> {
  private free: T[] = [];
  private created = 0;

  constructor(
    private readonly factory: () => T,
    private readonly reset?: (item: T) => void,
    prefill = 0,
  ) {
    for (let i = 0; i < prefill; i++) this.free.push(this.make());
  }

  private make(): T {
    this.created++;
    return this.factory();
  }

  acquire(): T {
    return this.free.pop() ?? this.make();
  }

  release(item: T): void {
    this.reset?.(item);
    this.free.push(item);
  }

  /** Nombre total d'objets créés par ce pool. */
  get size(): number {
    return this.created;
  }

  /** Nombre d'objets disponibles. */
  get available(): number {
    return this.free.length;
  }
}
