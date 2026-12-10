import type { Engine } from '../core/Engine';
import { PhysicsDebugView } from '../render/physicsBridge';
import type { QualityLevel } from '../render/Quality';
import type { Scene } from '../scene/Scene';

/**
 * Panneau de debug (touche F3) : statistiques de performance + réglages en direct.
 *
 * ```ts
 * const f = engine.debug.folder('Joueur');
 * f.slider('Vitesse', player, 'speed', 1, 20);
 * f.toggle('Invincible', () => god, (v) => (god = v));
 * f.button('Téléporter au départ', () => player.teleport(spawn));
 * f.watch('Position', () => player.position.y.toFixed(2));
 * ```
 * Le panneau ne coûte quasiment rien quand il est caché.
 */
export class DebugFolder {
  readonly element: HTMLElement;
  private watches: { el: HTMLElement; fn: () => unknown }[] = [];

  constructor(title: string, parent: HTMLElement) {
    this.element = document.createElement('details');
    (this.element as unknown as HTMLDetailsElement).open = true;
    const summary = document.createElement('summary');
    summary.textContent = title;
    Object.assign(summary.style, { cursor: 'pointer', fontWeight: 'bold', margin: '6px 0 4px', userSelect: 'none' });
    this.element.appendChild(summary);
    parent.appendChild(this.element);
  }

  private row(label: string): HTMLDivElement {
    const row = document.createElement('div');
    Object.assign(row.style, { display: 'flex', alignItems: 'center', gap: '6px', margin: '3px 0' });
    const l = document.createElement('span');
    l.textContent = label;
    Object.assign(l.style, { flex: '1', opacity: '0.85', whiteSpace: 'nowrap' });
    row.appendChild(l);
    this.element.appendChild(row);
    return row;
  }

  slider<T extends object>(label: string, target: T, key: keyof T & string, min: number, max: number, step = (max - min) / 100): this {
    const row = this.row(label);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(target[key]);
    input.style.width = '90px';
    const out = document.createElement('span');
    out.style.width = '42px';
    out.style.textAlign = 'right';
    const show = () => (out.textContent = Number(target[key]).toFixed(step < 1 ? 2 : 0));
    show();
    input.oninput = () => {
      (target as Record<string, unknown>)[key] = Number(input.value);
      show();
    };
    row.append(input, out);
    return this;
  }

  toggle(label: string, get: () => boolean, set: (v: boolean) => void): this {
    const row = this.row(label);
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.checked = get();
    input.onchange = () => set(input.checked);
    row.appendChild(input);
    this.watches.push({ el: input, fn: () => ((input as HTMLInputElement).checked = get()) });
    return this;
  }

  select<T extends string>(label: string, options: readonly T[], get: () => T, set: (v: T) => void): this {
    const row = this.row(label);
    const sel = document.createElement('select');
    for (const o of options) sel.add(new Option(o, o));
    sel.value = get();
    sel.onchange = () => set(sel.value as T);
    row.appendChild(sel);
    return this;
  }

  button(label: string, fn: () => void): this {
    const b = document.createElement('button');
    b.textContent = label;
    Object.assign(b.style, { width: '100%', margin: '3px 0', cursor: 'pointer' });
    b.onclick = fn;
    this.element.appendChild(b);
    return this;
  }

  watch(label: string, fn: () => unknown): this {
    const row = this.row(label);
    const v = document.createElement('span');
    v.style.fontVariantNumeric = 'tabular-nums';
    row.appendChild(v);
    this.watches.push({ el: v, fn: () => (v.textContent = String(fn())) });
    return this;
  }

  /** @internal */
  refresh(): void {
    for (const w of this.watches) w.fn();
  }

  /** @internal */
  onRemove: (() => void) | null = null;

  /** Retire le dossier du panneau. */
  remove(): void {
    this.element.remove();
    this.watches = [];
    this.onRemove?.();
  }
}

export class Debug {
  /** Touche d'affichage. */
  toggleKey = 'F3';
  visible = false;
  showColliders = false;
  /** Libère la souris à l'ouverture du panneau (et la reverrouille à la fermeture). */
  freeMouseOnShow = true;
  private relockOnHide = false;

  private root: HTMLDivElement;
  private stats: HTMLPreElement;
  private panel: HTMLDivElement;
  private folders: DebugFolder[] = [];
  private physicsView: PhysicsDebugView | null = null;
  private frames = 0;
  private accTime = 0;
  private fixedMs = 0;
  private fixedT0 = 0;
  private renderMs = 0;
  private worstFrame = 0;
  private refreshTimer = 0;
  private onKey: (e: KeyboardEvent) => void;

  constructor(private readonly engine: Engine) {
    this.root = document.createElement('div');
    Object.assign(this.root.style, {
      position: 'absolute', inset: '0', pointerEvents: 'none', zIndex: '1000', display: 'none',
      font: '12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace', color: '#e8e8e8',
    } satisfies Partial<CSSStyleDeclaration>);
    const box = { background: 'rgba(12,14,18,0.78)', borderRadius: '6px', padding: '8px 10px', pointerEvents: 'auto' };
    this.stats = document.createElement('pre');
    Object.assign(this.stats.style, { ...box, position: 'absolute', left: '8px', top: '8px', margin: '0', minWidth: '190px' });
    this.panel = document.createElement('div');
    Object.assign(this.panel.style, { ...box, position: 'absolute', right: '8px', top: '8px', width: '250px', maxHeight: 'calc(100% - 16px)', overflowY: 'auto' });
    // Le panneau ne doit pas voler les touches du jeu ni la souris.
    this.panel.addEventListener('mousedown', (e) => e.stopPropagation());
    this.root.append(this.stats, this.panel);
    engine.container.appendChild(this.root);

    this.onKey = (e: KeyboardEvent) => {
      if (e.code === this.toggleKey) {
        e.preventDefault();
        this.visible ? this.hide() : this.show();
      }
    };
    window.addEventListener('keydown', this.onKey);
    this.buildDefaults();
  }

  private buildDefaults(): void {
    const e = this.engine;
    const levels: QualityLevel[] = ['low', 'medium', 'high', 'ultra'];
    let level: QualityLevel = 'high';
    this.folder('Moteur')
      .select('Qualité', levels, () => level, (v) => { level = v; e.renderer.setQuality(v); })
      .toggle('Résolution dynamique', () => e.renderer.quality.dynamicResolution, (v) => e.renderer.setQuality({ dynamicResolution: v }))
      .toggle('Ombres', () => e.renderer.quality.shadows, (v) => e.renderer.setQuality({ shadows: v }))
      .toggle('Colliders', () => this.showColliders, (v) => this.setColliders(v))
      .slider('Vitesse du temps', e.time, 'timeScale', 0, 2, 0.05)
      .toggle('Pause', () => e.paused, (v) => (v ? e.pause() : e.resume()));
    this.folder('Post-process')
      .toggle('Bloom', () => e.renderer.postfx?.bloom.enabled ?? false, (v) => e.renderer.postfx && (e.renderer.postfx.bloom.enabled = v))
      .toggle('Rétro PS1', () => e.renderer.postfx?.retro.enabled ?? false, (v) => e.renderer.postfx && (e.renderer.postfx.retro.enabled = v))
      .toggle('Étalonnage', () => e.renderer.postfx?.grade.enabled ?? false, (v) => e.renderer.postfx && (e.renderer.postfx.grade.enabled = v))
      .toggle('FXAA', () => e.renderer.postfx?.fxaa.enabled ?? false, (v) => e.renderer.postfx && (e.renderer.postfx.fxaa.enabled = v));
  }

  folder(title: string): DebugFolder {
    const f = new DebugFolder(title, this.panel);
    f.onRemove = () => (this.folders = this.folders.filter((x) => x !== f));
    this.folders.push(f);
    return f;
  }

  show(): void {
    this.visible = true;
    this.root.style.display = 'block';
    const input = this.engine.input;
    if (this.freeMouseOnShow && input.pointerLocked) {
      this.relockOnHide = true;
      input.unlockPointer();
    }
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
    if (this.relockOnHide) {
      this.relockOnHide = false;
      // F3 est un geste utilisateur : le navigateur accepte de reverrouiller la souris.
      this.engine.input.lockPointer();
    }
  }

  setColliders(on: boolean): void {
    this.showColliders = on;
    const scene = this.engine.scene;
    if (on && scene && !this.physicsView) {
      this.physicsView = new PhysicsDebugView(scene.physics);
      scene.root.add(this.physicsView.object);
    } else if (!on && this.physicsView) {
      this.physicsView.dispose();
      this.physicsView = null;
    }
  }

  /** @internal */
  onSceneChange(_scene: Scene): void {
    if (this.physicsView) {
      this.physicsView.dispose();
      this.physicsView = null;
    }
    if (this.showColliders) this.setColliders(true);
  }

  /** @internal */
  beginFixed(): void {
    this.fixedT0 = performance.now();
  }

  /** @internal */
  endFixed(): void {
    this.fixedMs += performance.now() - this.fixedT0;
  }

  /** @internal */
  recordRender(ms: number): void {
    this.renderMs += ms;
  }

  /** @internal */
  update(dt: number): void {
    this.physicsView?.update();
    const real = this.engine.time.unscaledDelta;
    this.frames++;
    this.accTime += real;
    this.worstFrame = Math.max(this.worstFrame, real);
    this.refreshTimer += real;
    if (this.refreshTimer < 0.25) return;

    if (this.visible) {
      const e = this.engine;
      const info = e.renderer.info;
      const n = this.frames;
      const fps = n / this.accTime;
      const mem = (performance as { memory?: { usedJSHeapSize: number } }).memory;
      const scene = e.scene;
      this.stats.textContent = [
        `FPS         ${fps.toFixed(0)}`,
        `Frame       ${((this.accTime / n) * 1000).toFixed(2)} ms (pire ${(this.worstFrame * 1000).toFixed(1)})`,
        `Logique     ${(this.fixedMs / n).toFixed(2)} ms`,
        `Rendu CPU   ${(this.renderMs / n).toFixed(2)} ms`,
        `Draw calls  ${info.drawCalls}`,
        `Triangles   ${info.triangles.toLocaleString('fr-FR')}`,
        `Géométries  ${info.geometries}   Textures ${info.textures}`,
        `Shaders     ${info.programs}`,
        `Résolution  ${Math.round(e.renderer.resolutionScale * 100)} % (×${e.renderer.pixelRatio.toFixed(2)})`,
        `Entités     ${scene?.world.entityCount ?? 0}`,
        `Corps phys. ${scene?.physics.bodyCount ?? 0}`,
        mem ? `Mémoire JS  ${(mem.usedJSHeapSize / 1048576).toFixed(0)} Mo` : '',
        e.paused ? '— PAUSE —' : '',
      ].filter(Boolean).join('\n');
      for (const f of this.folders) f.refresh();
    }
    this.frames = 0;
    this.accTime = 0;
    this.fixedMs = 0;
    this.renderMs = 0;
    this.worstFrame = 0;
    this.refreshTimer = 0;
    void dt;
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKey);
    this.physicsView?.dispose();
    this.root.remove();
  }
}
