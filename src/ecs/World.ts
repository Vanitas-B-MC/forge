/**
 * ECS (Entity-Component-System) léger et rapide.
 *
 * - Entité   : simple numéro (`Entity`).
 * - Composant: données pures, déclarées avec `defineComponent`.
 * - Système  : fonction ou objet qui traite toutes les entités d'une requête.
 *
 * ```ts
 * const Health = defineComponent('Health', () => ({ hp: 100 }));
 * const Velocity = defineComponent('Velocity', () => ({ x: 0, y: 0, z: 0 }));
 *
 * const world = new World();
 * const e = world.create();
 * world.add(e, Health, { hp: 50 });
 *
 * const alive = world.query(Health);
 * world.addSystem((w, dt) => {
 *   alive.each((e) => { if (w.get(e, Health).hp <= 0) w.destroy(e); });
 * });
 * ```
 *
 * Les stockages sont des « sparse sets » (tableaux denses) : itération contiguë, ajout/retrait en O(1).
 * Les requêtes sont mises en cache et maintenues incrémentalement.
 */

export type Entity = number;

export interface ComponentType<T> {
  readonly id: number;
  readonly name: string;
  readonly create: () => T;
}

let nextComponentId = 0;

export function defineComponent<T>(name: string, create: () => T): ComponentType<T> {
  return { id: nextComponentId++, name, create };
}

/** Composant « marqueur » sans données (ex: `Player`, `Enemy`). */
export function defineTag(name: string): ComponentType<true> {
  return defineComponent(name, () => true as const);
}

class Store<T> {
  readonly dense: Entity[] = [];
  readonly data: T[] = [];
  readonly sparse = new Map<Entity, number>();

  has(e: Entity): boolean {
    return this.sparse.has(e);
  }

  get(e: Entity): T | undefined {
    const i = this.sparse.get(e);
    return i === undefined ? undefined : this.data[i];
  }

  set(e: Entity, value: T): void {
    const i = this.sparse.get(e);
    if (i !== undefined) {
      this.data[i] = value;
      return;
    }
    this.sparse.set(e, this.dense.length);
    this.dense.push(e);
    this.data.push(value);
  }

  delete(e: Entity): boolean {
    const i = this.sparse.get(e);
    if (i === undefined) return false;
    const last = this.dense.length - 1;
    if (i !== last) {
      const moved = this.dense[last];
      this.dense[i] = moved;
      this.data[i] = this.data[last];
      this.sparse.set(moved, i);
    }
    this.dense.pop();
    this.data.pop();
    this.sparse.delete(e);
    return true;
  }
}

/** Ensemble d'entités possédant tous les composants `all` et aucun des composants `none`. */
export class Query {
  readonly entities: Entity[] = [];
  private index = new Map<Entity, number>();
  private enterListeners: ((e: Entity) => void)[] = [];
  private exitListeners: ((e: Entity) => void)[] = [];

  constructor(
    readonly all: readonly ComponentType<unknown>[],
    readonly none: readonly ComponentType<unknown>[],
  ) {}

  get size(): number {
    return this.entities.length;
  }

  has(e: Entity): boolean {
    return this.index.has(e);
  }

  /**
   * Itère de la fin vers le début : on peut retirer des composants ou détruire
   * l'entité courante pendant l'itération sans en sauter aucune.
   */
  each(fn: (e: Entity) => void): void {
    const list = this.entities;
    for (let i = list.length - 1; i >= 0; i--) {
      if (i < list.length) fn(list[i]);
    }
  }

  first(): Entity | undefined {
    return this.entities[0];
  }

  /** Appelé quand une entité commence à correspondre à la requête. */
  onEnter(fn: (e: Entity) => void): () => void {
    this.enterListeners.push(fn);
    return () => (this.enterListeners = this.enterListeners.filter((f) => f !== fn));
  }

  /** Appelé quand une entité ne correspond plus (composant retiré ou entité détruite). */
  onExit(fn: (e: Entity) => void): () => void {
    this.exitListeners.push(fn);
    return () => (this.exitListeners = this.exitListeners.filter((f) => f !== fn));
  }

  /** @internal */
  _add(e: Entity): void {
    if (this.index.has(e)) return;
    this.index.set(e, this.entities.length);
    this.entities.push(e);
    for (const fn of this.enterListeners) fn(e);
  }

  /** @internal */
  _remove(e: Entity): void {
    const i = this.index.get(e);
    if (i === undefined) return;
    for (const fn of this.exitListeners) fn(e);
    const last = this.entities.length - 1;
    if (i !== last) {
      const moved = this.entities[last];
      this.entities[i] = moved;
      this.index.set(moved, i);
    }
    this.entities.pop();
    this.index.delete(e);
  }
}

export type SystemFn = (world: World, dt: number) => void;
export interface SystemObject {
  update(world: World, dt: number): void;
  /** Appelé à l'ajout du système. */
  init?(world: World): void;
  /** Appelé au retrait du système ou à la destruction du monde. */
  dispose?(world: World): void;
}
export type System = SystemFn | SystemObject;

/** `fixed` : à chaque pas fixe (avant la physique) ; `update` : chaque frame ; `late` : chaque frame, après `update`. */
export type SystemPhase = 'fixed' | 'update' | 'late';

interface SystemEntry {
  system: System;
  phase: SystemPhase;
  order: number;
  enabled: boolean;
}

export class World {
  private nextEntity = 1;
  private recycled: Entity[] = [];
  private alive = new Set<Entity>();
  private stores = new Map<number, Store<unknown>>();
  private queries = new Map<string, Query>();
  private queriesByComponent = new Map<number, Query[]>();
  private pendingDestroy = new Set<Entity>();
  private systems: SystemEntry[] = [];

  /** Nombre d'entités vivantes. */
  get entityCount(): number {
    return this.alive.size;
  }

  create(): Entity {
    const e = this.recycled.pop() ?? this.nextEntity++;
    this.alive.add(e);
    return e;
  }

  isAlive(e: Entity): boolean {
    return this.alive.has(e) && !this.pendingDestroy.has(e);
  }

  /** Détruit l'entité à la fin du système courant (sûr pendant une itération). */
  destroy(e: Entity): void {
    if (this.alive.has(e)) this.pendingDestroy.add(e);
  }

  /** Détruit immédiatement. Préférer `destroy` pendant une itération. */
  destroyNow(e: Entity): void {
    if (!this.alive.has(e)) return;
    for (const [id, store] of this.stores) {
      if (store.has(e)) {
        for (const q of this.queriesByComponent.get(id) ?? []) q._remove(e);
        store.delete(e);
      }
    }
    this.alive.delete(e);
    this.pendingDestroy.delete(e);
    this.recycled.push(e);
  }

  /** Applique les destructions différées. Appelé automatiquement après chaque système. */
  flush(): void {
    if (this.pendingDestroy.size === 0) return;
    for (const e of [...this.pendingDestroy]) this.destroyNow(e);
    this.pendingDestroy.clear();
  }

  private store<T>(type: ComponentType<T>): Store<T> {
    let s = this.stores.get(type.id);
    if (!s) {
      s = new Store<T>();
      this.stores.set(type.id, s);
    }
    return s as Store<T>;
  }

  /**
   * Ajoute un composant. Les valeurs de `init` sont fusionnées avec les valeurs par défaut
   * (pour les objets), ou remplacent la valeur par défaut (pour les autres types).
   */
  add<T>(e: Entity, type: ComponentType<T>, init?: Partial<T> | T): T {
    if (!this.alive.has(e)) throw new Error(`[Forge ECS] Entité ${e} inexistante`);
    const base = type.create();
    let value: T;
    if (init === undefined) value = base;
    else if (base !== null && typeof base === 'object' && !Array.isArray(base) && typeof init === 'object' && init !== null)
      value = Object.assign(base as object, init) as T;
    else value = init as T;

    const s = this.store(type);
    const had = s.has(e);
    s.set(e, value);
    if (!had) this.refreshQueries(e, type.id);
    return value;
  }

  remove<T>(e: Entity, type: ComponentType<T>): void {
    const s = this.stores.get(type.id);
    if (!s || !s.has(e)) return;
    const list = this.queriesByComponent.get(type.id) ?? [];
    // Les écouteurs onExit peuvent encore lire le composant retiré.
    for (const q of list) if (q.has(e) && q.all.includes(type as ComponentType<unknown>)) q._remove(e);
    s.delete(e);
    for (const q of list) if (!q.has(e) && this.matches(e, q)) q._add(e);
  }

  has<T>(e: Entity, type: ComponentType<T>): boolean {
    return this.stores.get(type.id)?.has(e) ?? false;
  }

  /** Renvoie le composant ; lève une erreur s'il est absent. */
  get<T>(e: Entity, type: ComponentType<T>): T {
    const v = this.stores.get(type.id)?.get(e);
    if (v === undefined) throw new Error(`[Forge ECS] L'entité ${e} n'a pas le composant ${type.name}`);
    return v as T;
  }

  tryGet<T>(e: Entity, type: ComponentType<T>): T | undefined {
    return this.stores.get(type.id)?.get(e) as T | undefined;
  }

  /** Requête mise en cache. `query(A, B)` ou `query({ all: [A, B], none: [C] })`. */
  query(...types: ComponentType<unknown>[]): Query;
  query(def: { all: ComponentType<unknown>[]; none?: ComponentType<unknown>[] }): Query;
  query(...args: unknown[]): Query {
    let all: ComponentType<unknown>[];
    let none: ComponentType<unknown>[] = [];
    const first = args[0] as { all?: ComponentType<unknown>[]; none?: ComponentType<unknown>[] } | undefined;
    if (args.length === 1 && first && Array.isArray(first.all)) {
      all = first.all;
      none = first.none ?? [];
    } else {
      all = args as ComponentType<unknown>[];
    }
    const key =
      all.map((t) => t.id).sort((a, b) => a - b).join(',') + '|' + none.map((t) => t.id).sort((a, b) => a - b).join(',');
    let q = this.queries.get(key);
    if (q) return q;

    q = new Query(all, none);
    this.queries.set(key, q);
    for (const t of [...all, ...none]) {
      let list = this.queriesByComponent.get(t.id);
      if (!list) this.queriesByComponent.set(t.id, (list = []));
      list.push(q);
    }
    // Remplissage initial à partir du plus petit stockage.
    if (all.length > 0) {
      const stores = all.map((t) => this.store(t));
      const smallest = stores.reduce((a, b) => (a.dense.length <= b.dense.length ? a : b));
      for (const e of smallest.dense) if (this.matches(e, q)) q._add(e);
    }
    return q;
  }

  private matches(e: Entity, q: Query): boolean {
    for (const t of q.all) if (!this.has(e, t)) return false;
    for (const t of q.none) if (this.has(e, t)) return false;
    return true;
  }

  private refreshQueries(e: Entity, componentId: number): void {
    const list = this.queriesByComponent.get(componentId);
    if (!list) return;
    for (const q of list) {
      if (this.matches(e, q)) q._add(e);
      else q._remove(e);
    }
  }

  // ----- Systèmes -----

  addSystem(system: System, options: { phase?: SystemPhase; order?: number } = {}): System {
    const entry: SystemEntry = { system, phase: options.phase ?? 'update', order: options.order ?? 0, enabled: true };
    this.systems.push(entry);
    // Tri stable : à ordre égal, l'ordre d'ajout est conservé.
    this.systems.sort((a, b) => a.order - b.order);
    if (typeof system !== 'function') system.init?.(this);
    return system;
  }

  removeSystem(system: System): void {
    const i = this.systems.findIndex((s) => s.system === system);
    if (i < 0) return;
    const [entry] = this.systems.splice(i, 1);
    if (typeof entry.system !== 'function') entry.system.dispose?.(this);
  }

  setSystemEnabled(system: System, enabled: boolean): void {
    const entry = this.systems.find((s) => s.system === system);
    if (entry) entry.enabled = enabled;
  }

  /** Exécute les systèmes d'une phase. Appelé par la Scene. */
  run(phase: SystemPhase, dt: number): void {
    for (const entry of this.systems) {
      if (entry.phase !== phase || !entry.enabled) continue;
      const s = entry.system;
      if (typeof s === 'function') s(this, dt);
      else s.update(this, dt);
      this.flush();
    }
  }

  /** Détruit toutes les entités et libère les systèmes. */
  clear(): void {
    for (const entry of this.systems) if (typeof entry.system !== 'function') entry.system.dispose?.(this);
    this.systems = [];
    for (const e of [...this.alive]) this.destroyNow(e);
    this.pendingDestroy.clear();
  }
}
