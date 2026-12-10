/**
 * Entrées clavier / souris / manette, unifiées par des « actions ».
 *
 * Les touches utilisent `KeyboardEvent.code` (position physique) : `KeyW` est la touche Z
 * sur un clavier AZERTY. Un binding « WASD » donne donc automatiquement « ZQSD » en France.
 *
 * Codes reconnus :
 *  - clavier : `KeyW`, `Space`, `ShiftLeft`, `ArrowUp`...
 *  - souris  : `Mouse0` (gauche), `Mouse1` (milieu), `Mouse2` (droit)
 *  - manette : `Pad:A`, `Pad:B`, `Pad:X`, `Pad:Y`, `Pad:LB`, `Pad:RB`, `Pad:LT`, `Pad:RT`,
 *              `Pad:Select`, `Pad:Start`, `Pad:LS`, `Pad:RS`, `Pad:Up`, `Pad:Down`, `Pad:Left`, `Pad:Right`
 *
 * ```ts
 * input.bind('jump', ['Space', 'Pad:A']);
 * input.bindAxis('moveX', { negative: ['KeyA', 'ArrowLeft'], positive: ['KeyD', 'ArrowRight'], padAxis: 0 });
 * if (input.justPressed('jump')) ...
 * const x = input.axis('moveX'); // -1..1
 * ```
 */

const PAD_BUTTONS = [
  'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Select', 'Start', 'LS', 'RS', 'Up', 'Down', 'Left', 'Right', 'Home',
];

export interface AxisBinding {
  negative?: string[];
  positive?: string[];
  /** Index d'axe de la manette standard : 0 = stick gauche X, 1 = gauche Y, 2 = droit X, 3 = droit Y. */
  padAxis?: number;
  /** Inverse l'axe manette. */
  invertPad?: boolean;
}

export class Input {
  /** Zone morte des sticks. */
  deadzone = 0.15;
  /** Sensibilité souris (multiplie mouseDelta). */
  mouseSensitivity = 1;

  /** Déplacement souris de la frame (pixels). */
  readonly mouseDelta = { x: 0, y: 0 };
  /** Position souris dans le canvas (pixels). */
  readonly mouse = { x: 0, y: 0 };
  /** Position souris normalisée (-1..1), pratique pour le raycast caméra. */
  readonly mouseNdc = { x: 0, y: 0 };
  /** Molette de la frame. */
  wheel = 0;
  /** Une manette est-elle connectée ? */
  gamepadConnected = false;

  private down = new Set<string>();
  private pressedThisFrame = new Set<string>();
  private releasedThisFrame = new Set<string>();
  private buffered = new Set<string>();
  private actions = new Map<string, string[]>();
  private axes = new Map<string, AxisBinding>();
  private padAxes: number[] = [];
  private padPrev = new Set<string>();
  private cleanup: (() => void)[] = [];
  private pendingDelta = { x: 0, y: 0 };
  private pendingWheel = 0;
  private anyKeyWaiters: ((code: string) => void)[] = [];

  constructor(private readonly element: HTMLElement) {
    const on = <K extends keyof WindowEventMap>(target: EventTarget, type: K | string, fn: (e: never) => void, opts?: AddEventListenerOptions) => {
      target.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => target.removeEventListener(type, fn as EventListener, opts));
    };

    // Saisie dans un champ texte (nom du personnage, chat...) : le jeu ne réagit pas aux touches.
    const typing = (e: Event) => {
      const t = e.target as HTMLElement | null;
      return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable === true);
    };
    on(window, 'keydown', (e: KeyboardEvent) => {
      if (e.repeat || typing(e)) return;
      this.press(e.code);
      if (this.preventDefaultKeys.has(e.code)) e.preventDefault();
    });
    on(window, 'keyup', (e: KeyboardEvent) => this.release(e.code));
    on(element, 'mousedown', (e: MouseEvent) => this.press(`Mouse${e.button}`));
    on(window, 'mouseup', (e: MouseEvent) => this.release(`Mouse${e.button}`));
    on(window, 'mousemove', (e: MouseEvent) => {
      this.pendingDelta.x += e.movementX;
      this.pendingDelta.y += e.movementY;
      const r = element.getBoundingClientRect();
      this.mouse.x = e.clientX - r.left;
      this.mouse.y = e.clientY - r.top;
      this.mouseNdc.x = (this.mouse.x / r.width) * 2 - 1;
      this.mouseNdc.y = -(this.mouse.y / r.height) * 2 + 1;
    });
    on(element, 'wheel', (e: WheelEvent) => {
      this.pendingWheel += Math.sign(e.deltaY);
    }, { passive: true });
    on(element, 'contextmenu', (e: Event) => e.preventDefault());
    void this.loadKeyboardLayout();
    // Perte de focus : on relâche tout pour éviter les touches « collées ».
    on(window, 'blur', () => this.releaseAll());
    on(document, 'visibilitychange', () => document.hidden && this.releaseAll());
  }

  /** Touches dont le comportement navigateur est bloqué (défilement de la page...). */
  preventDefaultKeys = new Set(['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab']);

  // ----- Bindings -----

  bind(action: string, codes: string[]): this {
    this.actions.set(action, codes);
    return this;
  }

  bindAxis(name: string, binding: AxisBinding): this {
    this.axes.set(name, binding);
    return this;
  }

  private layout: Map<string, string> | null = null;

  /**
   * Charge la disposition réelle du clavier (Chrome / Edge) : `keyLabel('KeyQ')` renverra « A » en AZERTY.
   * Appelé automatiquement ; sans support navigateur, les libellés QWERTY sont utilisés.
   */
  async loadKeyboardLayout(): Promise<void> {
    try {
      const kb = (navigator as { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard;
      if (kb?.getLayoutMap) this.layout = await kb.getLayoutMap();
    } catch {
      /* non supporté */
    }
  }

  /** Libellé lisible d'un code de touche, selon la disposition du clavier du joueur. */
  keyLabel(code: string): string {
    const fromLayout = this.layout?.get(code);
    if (fromLayout) return fromLayout === ' ' ? 'Espace' : fromLayout.toUpperCase();
    const names: Record<string, string> = {
      Mouse0: 'Clic G', Mouse1: 'Clic M', Mouse2: 'Clic D', Space: 'Espace', ShiftLeft: 'Maj', ShiftRight: 'Maj',
      ControlLeft: 'Ctrl', ControlRight: 'Ctrl', Escape: 'Échap', Enter: 'Entrée', Tab: 'Tab', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
    };
    return names[code] ?? code.replace(/^Key/, '').replace(/^Digit/, '').replace(/^Pad:/, '🎮 ');
  }

  /** Libellé de la première touche liée à une action. */
  actionLabel(action: string): string {
    const code = this.actions.get(action)?.find((c) => !c.startsWith('Pad:'));
    return code ? this.keyLabel(code) : '';
  }

  getBinding(action: string): readonly string[] {
    return this.actions.get(action) ?? [];
  }

  /** Bindings sérialisables (pour un menu de remappage sauvegardé). */
  exportBindings(): Record<string, string[]> {
    return Object.fromEntries(this.actions);
  }

  importBindings(bindings: Record<string, string[]>): void {
    for (const [k, v] of Object.entries(bindings)) this.actions.set(k, v);
  }

  /** Attend la prochaine touche/bouton pressé (menu de remappage). */
  waitForAnyKey(): Promise<string> {
    return new Promise((resolve) => this.anyKeyWaiters.push(resolve));
  }

  // ----- Lecture -----

  /** L'action (ou un code brut) est-elle maintenue ? */
  pressed(action: string): boolean {
    return this.anyOf(action, this.down);
  }

  /** L'action vient d'être pressée cette frame. À lire dans `update()`. */
  justPressed(action: string): boolean {
    return this.anyOf(action, this.pressedThisFrame);
  }

  justReleased(action: string): boolean {
    return this.anyOf(action, this.releasedThisFrame);
  }

  /**
   * Version « tamponnée » de justPressed, sûre dans `fixedUpdate()` :
   * renvoie true une seule fois après chaque appui, même si aucun pas fixe n'a eu lieu cette frame.
   */
  consume(action: string): boolean {
    const codes = this.actions.get(action) ?? [action];
    let hit = false;
    for (const c of codes) if (this.buffered.delete(c)) hit = true;
    return hit;
  }

  /** Valeur d'axe dans [-1, 1]. */
  axis(name: string): number {
    const b = this.axes.get(name);
    if (!b) return 0;
    let v = 0;
    if (b.negative?.some((c) => this.down.has(c))) v -= 1;
    if (b.positive?.some((c) => this.down.has(c))) v += 1;
    if (b.padAxis !== undefined) {
      const raw = this.padAxes[b.padAxis] ?? 0;
      if (Math.abs(raw) > this.deadzone) {
        const scaled = (Math.abs(raw) - this.deadzone) / (1 - this.deadzone);
        v += Math.sign(raw) * scaled * (b.invertPad ? -1 : 1);
      }
    }
    return Math.max(-1, Math.min(1, v));
  }

  /** Deux axes combinés, normalisés pour que la diagonale ne soit pas plus rapide. */
  vector(xAxis: string, yAxis: string): { x: number; y: number } {
    let x = this.axis(xAxis);
    let y = this.axis(yAxis);
    const len = Math.hypot(x, y);
    if (len > 1) {
      x /= len;
      y /= len;
    }
    return { x, y };
  }

  // ----- Pointer lock -----

  get pointerLocked(): boolean {
    return document.pointerLockElement === this.element;
  }

  lockPointer(): void {
    if (!this.pointerLocked) {
      // `unadjustedMovement` supprime l'accélération souris de l'OS quand c'est supporté.
      const req = (this.element.requestPointerLock as (o?: unknown) => Promise<void> | void).call(this.element, {
        unadjustedMovement: true,
      });
      if (req instanceof Promise) req.catch(() => this.element.requestPointerLock());
    }
  }

  unlockPointer(): void {
    if (this.pointerLocked) document.exitPointerLock();
  }

  // ----- Cycle de frame (appelé par l'Engine) -----

  /** Début de frame : lit la manette et publie les deltas souris. */
  beginFrame(): void {
    this.mouseDelta.x = this.pendingDelta.x * this.mouseSensitivity;
    this.mouseDelta.y = this.pendingDelta.y * this.mouseSensitivity;
    this.pendingDelta.x = this.pendingDelta.y = 0;
    this.wheel = this.pendingWheel;
    this.pendingWheel = 0;
    this.pollGamepad();
  }

  /** Fin de frame : efface les états « just ». */
  endFrame(): void {
    this.pressedThisFrame.clear();
    this.releasedThisFrame.clear();
  }

  dispose(): void {
    for (const fn of this.cleanup) fn();
    this.cleanup = [];
    this.releaseAll();
  }

  // ----- Interne -----

  private anyOf(action: string, set: Set<string>): boolean {
    const codes = this.actions.get(action);
    if (!codes) return set.has(action);
    for (const c of codes) if (set.has(c)) return true;
    return false;
  }

  private press(code: string): void {
    if (this.down.has(code)) return;
    this.down.add(code);
    this.pressedThisFrame.add(code);
    this.buffered.add(code);
    if (this.anyKeyWaiters.length) {
      const waiters = this.anyKeyWaiters;
      this.anyKeyWaiters = [];
      for (const w of waiters) w(code);
    }
  }

  private release(code: string): void {
    if (!this.down.delete(code)) return;
    this.releasedThisFrame.add(code);
  }

  private releaseAll(): void {
    for (const c of [...this.down]) this.release(c);
    this.buffered.clear();
  }

  private pollGamepad(): void {
    const pads = typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : [];
    const pad = Array.from(pads).find((p): p is Gamepad => !!p && p.connected);
    this.gamepadConnected = !!pad;
    const now = new Set<string>();
    if (pad) {
      this.padAxes = Array.from(pad.axes);
      pad.buttons.forEach((b, i) => {
        const name = PAD_BUTTONS[i];
        if (name && (b.pressed || b.value > 0.5)) now.add(`Pad:${name}`);
      });
    } else {
      this.padAxes = [];
    }
    for (const c of now) if (!this.padPrev.has(c)) this.press(c);
    for (const c of this.padPrev) if (!now.has(c)) this.release(c);
    this.padPrev = now;
  }
}
