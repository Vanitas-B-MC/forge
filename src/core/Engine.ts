import { Assets, type AssetsOptions } from '../assets/Assets';
import { AudioSystem } from '../audio/Audio';
import { Input } from '../input/Input';
import { InstancedGroup } from '../render/Instancing';
import { Renderer, type RendererOptions } from '../render/Renderer';
import type { Scene } from '../scene/Scene';
import { SceneManager } from '../scene/SceneManager';
import { Debug } from '../tools/Debug';
import { EventBus } from './EventBus';
import { Loop, type Time } from './Loop';

export interface EngineOptions extends RendererOptions {
  /** Élément ou sélecteur CSS qui contiendra le canvas. Défaut : document.body (plein écran). */
  container?: HTMLElement | string;
  /** Pas fixe en secondes. Défaut : 1/60. */
  fixedStep?: number;
  /** Affiche le panneau de debug au démarrage (sinon : touche F3). */
  debug?: boolean;
  assets?: AssetsOptions;
  /** Met en pause l'audio quand l'onglet est caché. Défaut : true. */
  pauseAudioWhenHidden?: boolean;
}

export interface EngineEvents {
  'scene:change': { name: string; scene: Scene };
  pause: void;
  resume: void;
}

/**
 * Point d'entrée du moteur.
 *
 * ```ts
 * const engine = new Engine({ container: '#app', quality: 'high' });
 * engine.scenes.register('level', () => new Level());
 * await engine.scenes.go('level');
 * engine.start();
 * ```
 */
export class Engine {
  readonly container: HTMLElement;
  readonly renderer: Renderer;
  readonly input: Input;
  readonly assets: Assets;
  readonly audio: AudioSystem;
  readonly loop: Loop;
  readonly scenes: SceneManager;
  readonly debug: Debug;
  readonly events = new EventBus<EngineEvents>();

  private _paused = false;
  private cleanup: (() => void)[] = [];
  private postfxReady = false;

  constructor(options: EngineOptions = {}) {
    const c = options.container ?? document.body;
    const el = typeof c === 'string' ? document.querySelector<HTMLElement>(c) : c;
    if (!el) throw new Error(`[Forge] Conteneur introuvable : ${String(c)}`);
    this.container = el;
    if (el === document.body) {
      Object.assign(document.body.style, { margin: '0', width: '100vw', height: '100vh', overflow: 'hidden' });
    }
    if (getComputedStyle(el).position === 'static') el.style.position = 'relative';

    this.renderer = new Renderer(el, options);
    this.input = new Input(this.renderer.canvas);
    this.assets = new Assets(options.assets);
    this.audio = new AudioSystem();
    this.loop = new Loop(
      {
        fixedUpdate: (dt) => this.fixedUpdate(dt),
        update: (dt, alpha) => this.update(dt, alpha),
        render: () => this.render(),
      },
      { fixedStep: options.fixedStep },
    );
    this.scenes = new SceneManager(this);
    this.debug = new Debug(this);
    if (options.debug) this.debug.show();

    const onVisibility = () => {
      if (document.hidden) {
        if (options.pauseAudioWhenHidden !== false) void this.audio.suspend();
      } else {
        this.loop.resetClock();
        if (options.pauseAudioWhenHidden !== false && !this._paused) void this.audio.resume();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    this.cleanup.push(() => document.removeEventListener('visibilitychange', onVisibility));
  }

  get time(): Time {
    return this.loop.time;
  }

  get scene(): Scene | null {
    return this.scenes.current;
  }

  get paused(): boolean {
    return this._paused;
  }

  start(): void {
    this.loop.start();
  }

  stop(): void {
    this.loop.stop();
  }

  /** Pause du gameplay (pas fixes et update arrêtés) ; le rendu et les entrées continuent (menu pause). */
  pause(): void {
    if (this._paused) return;
    this._paused = true;
    this.events.emit('pause');
  }

  resume(): void {
    if (!this._paused) return;
    this._paused = false;
    this.loop.resetClock();
    this.events.emit('resume');
  }

  /** @internal Appelé par le SceneManager quand une scène devient active. */
  _activate(scene: Scene): void {
    if (!this.postfxReady) {
      this.renderer.initPostFX(scene.root, scene.camera);
      this.postfxReady = true;
    } else {
      this.renderer.postfx.setScene(scene.root, scene.camera);
    }
    this.renderer.setCamera(scene.camera);
    this.audio.attach(scene.camera, scene.root);
    this.debug.onSceneChange(scene);
  }

  /** Remplace la caméra active de la scène courante. */
  setCamera(camera: Scene['camera']): void {
    const s = this.scene;
    if (!s) return;
    s.camera = camera;
    this._activate(s);
  }

  private fixedUpdate(dt: number): void {
    const s = this.scene;
    if (!s || this._paused) return;
    this.debug.beginFixed();
    s._fixedStep(dt);
    this.debug.endFixed();
  }

  private update(dt: number, alpha: number): void {
    this.input.beginFrame();
    const s = this.scene;
    if (s) {
      if (this._paused) {
        // En pause, seule la logique d'interface de la scène tourne (dt = 0).
        s.update?.(0, alpha);
      } else {
        s._frame(dt, alpha);
      }
    }
    this.debug.update(dt);
    this.input.endFrame();
  }

  private render(): void {
    const s = this.scene;
    if (!s) return;
    InstancedGroup.flushAll();
    const t0 = performance.now();
    this.renderer.render(s.root, s.camera, this.time.unscaledDelta);
    this.debug.recordRender(performance.now() - t0);
    this.renderer.updateDynamicResolution(this.time.unscaledDelta);
  }

  dispose(): void {
    this.loop.stop();
    this.scene?.exit?.();
    this.scene?.dispose();
    this.debug.dispose();
    this.input.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    for (const fn of this.cleanup) fn();
  }
}
