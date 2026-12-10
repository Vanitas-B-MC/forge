/**
 * Boucle de jeu à pas fixe (« fix your timestep »).
 *
 * - `fixedUpdate(dt)` est appelé à fréquence constante (60 Hz par défaut) : physique, gameplay déterministe.
 * - `update(dt, alpha)` est appelé une fois par frame : caméra, animations, effets.
 *   `alpha` ∈ [0, 1] sert à interpoler les positions entre deux pas fixes (mouvement fluide sur écran 144 Hz).
 * - Le delta est plafonné pour éviter la « spirale de la mort » après un onglet en arrière-plan.
 */
export interface Time {
  /** Delta de la frame (s), après timeScale. */
  delta: number;
  /** Delta réel de la frame (s), sans timeScale. */
  unscaledDelta: number;
  /** Pas fixe (s). */
  readonly fixedDelta: number;
  /** Temps de jeu écoulé (s), après timeScale. */
  elapsed: number;
  /** Facteur d'interpolation entre deux pas fixes. */
  alpha: number;
  /** Numéro de frame. */
  frame: number;
  /** Nombre de pas fixes exécutés pendant la dernière frame. */
  fixedSteps: number;
  /** 1 = normal, 0.5 = ralenti, 0 = pause du gameplay. */
  timeScale: number;
}

export interface LoopOptions {
  fixedStep?: number;
  maxDelta?: number;
  maxFixedSteps?: number;
}

export interface LoopCallbacks {
  fixedUpdate(dt: number): void;
  update(dt: number, alpha: number): void;
  render(): void;
}

export class Loop {
  readonly time: Time;
  private accumulator = 0;
  private last = -1;
  private rafId = 0;
  private running = false;
  private readonly maxDelta: number;
  private readonly maxFixedSteps: number;

  constructor(
    private readonly callbacks: LoopCallbacks,
    options: LoopOptions = {},
  ) {
    this.maxDelta = options.maxDelta ?? 0.25;
    this.maxFixedSteps = options.maxFixedSteps ?? 5;
    this.time = {
      delta: 0,
      unscaledDelta: 0,
      fixedDelta: options.fixedStep ?? 1 / 60,
      elapsed: 0,
      alpha: 0,
      frame: 0,
      fixedSteps: 0,
      timeScale: 1,
    };
  }

  get isRunning(): boolean {
    return this.running;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.last = -1;
    const frame = (now: number) => {
      if (!this.running) return;
      this.rafId = requestAnimationFrame(frame);
      this.tick(now / 1000);
    };
    this.rafId = requestAnimationFrame(frame);
  }

  stop(): void {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  /** Avance la boucle jusqu'à `nowSeconds`. Public pour les tests et le pas-à-pas. */
  tick(nowSeconds: number): void {
    const t = this.time;
    if (this.last < 0) this.last = nowSeconds;
    let raw = nowSeconds - this.last;
    this.last = nowSeconds;
    if (raw < 0) raw = 0;
    if (raw > this.maxDelta) raw = this.maxDelta;

    t.unscaledDelta = raw;
    t.delta = raw * t.timeScale;
    t.elapsed += t.delta;
    t.frame++;

    this.accumulator += t.delta;
    let steps = 0;
    while (this.accumulator >= t.fixedDelta && steps < this.maxFixedSteps) {
      this.callbacks.fixedUpdate(t.fixedDelta);
      this.accumulator -= t.fixedDelta;
      steps++;
    }
    // Trop de retard : on abandonne le surplus plutôt que de geler le jeu.
    if (steps === this.maxFixedSteps && this.accumulator > t.fixedDelta) this.accumulator = 0;
    t.fixedSteps = steps;
    t.alpha = this.accumulator / t.fixedDelta;

    this.callbacks.update(t.delta, t.alpha);
    this.callbacks.render();
  }

  /** Oublie le temps écoulé (à appeler au retour d'un onglet en arrière-plan ou après un chargement). */
  resetClock(): void {
    this.last = -1;
    this.accumulator = 0;
  }
}
