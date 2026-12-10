/**
 * Machine à états finis : IA d'ennemis, états du joueur (attaque, roulade...), menus.
 *
 * ```ts
 * const fsm = new StateMachine(enemy, {
 *   idle:   { update: (e) => { if (e.seesPlayer()) fsm.go('chase'); } },
 *   chase:  { enter: (e) => e.roar(), update: (e, dt) => e.moveToPlayer(dt) },
 *   attack: { update: (e) => { if (fsm.time > 0.8) fsm.go('chase'); } },
 * }, 'idle');
 * fsm.update(dt);
 * ```
 */
export interface State<C, K extends string = string> {
  enter?(ctx: C, previous: K | null): void;
  update?(ctx: C, dt: number): void;
  exit?(ctx: C, next: K): void;
}

export class StateMachine<C, K extends string> {
  private _current: K;
  private _previous: K | null = null;
  /** Temps passé dans l'état courant (s). */
  time = 0;

  constructor(
    readonly ctx: C,
    private readonly states: Record<K, State<C, K>>,
    initial: K,
  ) {
    this._current = initial;
    this.states[initial].enter?.(ctx, null);
  }

  get current(): K {
    return this._current;
  }

  get previous(): K | null {
    return this._previous;
  }

  is(...keys: K[]): boolean {
    return keys.includes(this._current);
  }

  /** Change d'état (ré-entre dans l'état courant si `force`). */
  go(next: K, force = false): void {
    if (next === this._current && !force) return;
    const prev = this._current;
    this.states[prev].exit?.(this.ctx, next);
    this._previous = prev;
    this._current = next;
    this.time = 0;
    this.states[next].enter?.(this.ctx, prev);
  }

  update(dt: number): void {
    this.time += dt;
    this.states[this._current].update?.(this.ctx, dt);
  }
}
