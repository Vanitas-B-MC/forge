import type { Engine } from '../core/Engine';
import type { Scene } from './Scene';

export type SceneFactory = () => Scene;

/**
 * Gère les scènes : enregistrement, chargement avec écran de progression, transition en fondu.
 *
 * ```ts
 * engine.scenes.register('menu', () => new MenuScene());
 * engine.scenes.register('level', () => new LevelScene());
 * await engine.scenes.go('menu');
 * engine.scenes.go('level', { difficulty: 2 });
 * ```
 */
export class SceneManager {
  current: Scene | null = null;
  currentName: string | null = null;
  /** Durée du fondu (ms). 0 = coupure franche. */
  fadeDuration = 350;
  /** Couleur du fondu. */
  fadeColor = '#000';

  private factories = new Map<string, SceneFactory>();
  private overlay: HTMLDivElement;
  private bar: HTMLDivElement;
  private switching: Promise<void> | null = null;
  private queued: { name: string; data?: unknown } | null = null;

  constructor(private readonly engine: Engine) {
    this.overlay = document.createElement('div');
    Object.assign(this.overlay.style, {
      position: 'absolute',
      inset: '0',
      background: this.fadeColor,
      opacity: '0',
      pointerEvents: 'none',
      transition: 'opacity 0ms linear',
      zIndex: '50',
      display: 'flex',
      alignItems: 'flex-end',
    } satisfies Partial<CSSStyleDeclaration>);
    this.bar = document.createElement('div');
    Object.assign(this.bar.style, {
      height: '3px',
      width: '0%',
      background: '#fff',
      opacity: '0.8',
      transition: 'width 120ms ease-out',
    } satisfies Partial<CSSStyleDeclaration>);
    this.overlay.appendChild(this.bar);
    engine.container.appendChild(this.overlay);
  }

  register(name: string, factory: SceneFactory): this {
    this.factories.set(name, factory);
    return this;
  }

  has(name: string): boolean {
    return this.factories.has(name);
  }

  /** Change de scène. Les appels pendant une transition sont mis en file (le dernier gagne). */
  go(name: string, data?: unknown): Promise<void> {
    if (this.switching) {
      this.queued = { name, data };
      return this.switching;
    }
    this.switching = this.doSwitch(name, data).finally(() => {
      this.switching = null;
      const q = this.queued;
      this.queued = null;
      if (q) void this.go(q.name, q.data);
    });
    return this.switching;
  }

  /** Relance la scène courante (recommencer le niveau). */
  restart(data?: unknown): Promise<void> {
    if (!this.currentName) return Promise.resolve();
    return this.go(this.currentName, data);
  }

  private fade(to: 0 | 1): Promise<void> {
    const ms = this.fadeDuration;
    this.overlay.style.background = this.fadeColor;
    this.overlay.style.transition = `opacity ${ms}ms ease`;
    this.overlay.style.pointerEvents = to ? 'auto' : 'none';
    this.overlay.style.opacity = String(to);
    return new Promise((r) => setTimeout(r, ms));
  }

  private async doSwitch(name: string, data?: unknown): Promise<void> {
    const factory = this.factories.get(name);
    if (!factory) throw new Error(`[Forge] Scène inconnue : "${name}"`);
    const engine = this.engine;

    if (this.current && this.fadeDuration > 0) await this.fade(1);
    else {
      // Premier chargement : écran couvert immédiatement (barre de progression visible).
      this.overlay.style.transition = 'none';
      this.overlay.style.background = this.fadeColor;
      this.overlay.style.opacity = '1';
    }
    this.bar.style.width = '0%';

    const old = this.current;
    if (old) {
      old.exit?.();
      engine.audio.stopAll();
      old.dispose();
      this.current = null;
    }

    const scene = factory();
    scene.engine = engine;
    const manifest = await scene.preload?.();
    if (manifest && typeof manifest === 'object') {
      await engine.assets.loadManifest(manifest, (p) => (this.bar.style.width = `${Math.round(p * 100)}%`));
    }
    await scene.init?.();
    engine._activate(scene);
    // Compile les shaders maintenant plutôt qu'au premier affichage (évite une saccade).
    await engine.renderer.precompile(scene.root, scene.camera).catch(() => {});

    this.current = scene;
    this.currentName = name;
    scene.enter?.(data);
    engine.loop.resetClock();
    engine.events.emit('scene:change', { name, scene });

    this.bar.style.width = '0%';
    if (this.fadeDuration > 0) await this.fade(0);
    else this.overlay.style.opacity = '0';
  }
}
