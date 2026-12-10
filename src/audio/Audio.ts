import { Audio as ThreeAudio, AudioListener, PositionalAudio, Vector3, type Camera, type Object3D, type Scene } from 'three';

/**
 * Audio du jeu : bus de volume (master / music / sfx / ui), sons 2D, sons 3D spatialisés
 * avec un nombre de voix limité, et musique avec fondu enchaîné.
 *
 * Les navigateurs bloquent l'audio avant la première interaction : le contexte est
 * débloqué automatiquement au premier clic / touche.
 */

export type Bus = 'music' | 'sfx' | 'ui';

/**
 * Ce que le système audio utilise d'une voix. `THREE.Audio` (GainNode) et `THREE.PositionalAudio` (PannerNode)
 * n'ont pas le même type générique : une interface structurelle commune évite de les opposer.
 */
interface Voice {
  gain: GainNode;
  isPlaying: boolean;
  play(): unknown;
  stop(): unknown;
  setBuffer(buffer: AudioBuffer): unknown;
  setLoop(loop: boolean): unknown;
  setVolume(volume: number): unknown;
  setPlaybackRate(rate: number): unknown;
}

export interface PlayOptions {
  bus?: Bus;
  volume?: number;
  /** Variation aléatoire de hauteur (ex: 0.1 = ±10 %), évite l'effet « mitraillette ». */
  pitchVariance?: number;
  playbackRate?: number;
  loop?: boolean;
}

export interface Play3DOptions extends PlayOptions {
  /** Distance à partir de laquelle le volume baisse. */
  refDistance?: number;
  maxDistance?: number;
  rolloff?: number;
}

export class AudioSystem {
  readonly listener: AudioListener;
  private buses: Record<Bus, GainNode>;
  private buffers = new Map<string, AudioBuffer>();
  private voices3D: PositionalAudio[] = [];
  private voices2D: ThreeAudio[] = [];
  private music: ThreeAudio | null = null;
  private musicKey: string | null = null;
  private unlockCleanup: () => void;
  private scene: Scene | null = null;
  private readonly tmp = new Vector3();

  constructor(maxVoices3D = 24, maxVoices2D = 16) {
    this.listener = new AudioListener();
    const ctx = this.listener.context;
    const make = () => {
      const g = ctx.createGain();
      g.connect(this.listener.getInput());
      return g;
    };
    this.buses = { music: make(), sfx: make(), ui: make() };

    for (let i = 0; i < maxVoices3D; i++) this.voices3D.push(this.route(new PositionalAudio(this.listener), 'sfx'));
    for (let i = 0; i < maxVoices2D; i++) this.voices2D.push(this.route(new ThreeAudio(this.listener), 'sfx'));

    const unlock = () => {
      if (ctx.state !== 'running') void ctx.resume();
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
    this.unlockCleanup = () => {
      window.removeEventListener('pointerdown', unlock);
      window.removeEventListener('keydown', unlock);
    };
  }

  get context(): AudioContext {
    return this.listener.context;
  }

  /** Attache l'écouteur à la caméra active (fait par l'Engine à chaque changement de scène). */
  attach(camera: Camera, scene: Scene): void {
    if (this.listener.parent !== camera) camera.add(this.listener);
    // Les voix 3D vivent dans la scène pour pouvoir être positionnées librement.
    if (this.scene !== scene) {
      for (const v of this.voices3D) {
        if (v.isPlaying) v.stop();
        scene.add(v);
      }
      this.scene = scene;
    }
  }

  // ----- Volumes -----

  setMasterVolume(v: number): void {
    this.listener.setMasterVolume(v);
  }

  getMasterVolume(): number {
    return this.listener.getMasterVolume();
  }

  setVolume(bus: Bus, v: number): void {
    this.buses[bus].gain.setTargetAtTime(v, this.context.currentTime, 0.02);
  }

  getVolume(bus: Bus): number {
    return this.buses[bus].gain.value;
  }

  // ----- Ressources -----

  /** Enregistre un AudioBuffer sous une clé (chargé par Assets ou synthétisé). */
  register(key: string, buffer: AudioBuffer): void {
    this.buffers.set(key, buffer);
  }

  private buffer(key: string): AudioBuffer {
    const b = this.buffers.get(key);
    if (!b) throw new Error(`[Forge Audio] Son inconnu : "${key}" (utilisez audio.register)`);
    return b;
  }

  /**
   * Crée un son procédural (aucun fichier nécessaire) — pratique pour prototyper.
   * `fn(t, i)` renvoie l'échantillon (-1..1) au temps t (s).
   */
  synthesize(key: string, duration: number, fn: (t: number, i: number) => number): AudioBuffer {
    const rate = this.context.sampleRate;
    const length = Math.max(1, Math.floor(duration * rate));
    const buffer = this.context.createBuffer(1, length, rate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = fn(i / rate, i);
    this.register(key, buffer);
    return buffer;
  }

  // ----- Lecture -----

  private route<T extends Voice>(sound: T, bus: Bus): T {
    sound.gain.disconnect();
    sound.gain.connect(this.buses[bus]);
    return sound;
  }

  private pickVoice<T extends Voice>(voices: T[]): T {
    // Une voix libre, sinon on recycle la première (la plus ancienne en pratique).
    const free = voices.find((v) => !v.isPlaying);
    if (free) return free;
    const v = voices.shift()!;
    voices.push(v);
    v.stop();
    return v;
  }

  private configure(sound: Voice, key: string, opts: PlayOptions): void {
    this.route(sound, opts.bus ?? 'sfx');
    sound.setBuffer(this.buffer(key));
    sound.setLoop(!!opts.loop);
    sound.setVolume(opts.volume ?? 1);
    const variance = opts.pitchVariance ?? 0;
    sound.setPlaybackRate((opts.playbackRate ?? 1) * (1 + (Math.random() * 2 - 1) * variance));
  }

  /** Son non spatialisé (UI, voix off...). */
  play(key: string, opts: PlayOptions = {}): ThreeAudio {
    const v = this.pickVoice(this.voices2D);
    this.configure(v, key, { bus: 'sfx', ...opts });
    v.play();
    return v;
  }

  /**
   * Son 3D à une position fixe, ou qui suit un objet (`follow`).
   * Pour un son qui suit un objet longtemps (moteur, ambiance), préférez `createEmitter`.
   */
  play3D(key: string, at: { x: number; y: number; z: number } | Object3D, opts: Play3DOptions = {}): PositionalAudio {
    const v = this.pickVoice(this.voices3D);
    this.configure(v, key, opts);
    v.setRefDistance(opts.refDistance ?? 4);
    v.setMaxDistance(opts.maxDistance ?? 60);
    v.setRolloffFactor(opts.rolloff ?? 1);
    v.setDistanceModel('inverse');
    const pos = (at as Object3D).isObject3D ? (at as Object3D).getWorldPosition(this.tmp) : (at as Vector3);
    v.position.set(pos.x, pos.y, pos.z);
    v.updateMatrixWorld();
    v.play();
    return v;
  }

  /** Émetteur sonore dédié attaché à un objet (hors pool). Pensez à `disconnect()` à la destruction. */
  createEmitter(target: Object3D, key: string, opts: Play3DOptions = {}): PositionalAudio {
    const s = new PositionalAudio(this.listener);
    this.configure(s, key, opts);
    s.setRefDistance(opts.refDistance ?? 4);
    s.setMaxDistance(opts.maxDistance ?? 60);
    target.add(s);
    return s;
  }

  // ----- Musique -----

  /** Joue une musique en boucle avec fondu enchaîné (`fade` en secondes). */
  playMusic(key: string, fade = 1.5, volume = 1): void {
    if (this.musicKey === key && this.music?.isPlaying) return;
    const ctx = this.context;
    const old = this.music;
    if (old) {
      old.gain.gain.setTargetAtTime(0, ctx.currentTime, fade / 4);
      setTimeout(() => old.isPlaying && old.stop(), fade * 1000 + 100);
    }
    const m = this.route(new ThreeAudio(this.listener), 'music');
    m.setBuffer(this.buffer(key));
    m.setLoop(true);
    m.gain.gain.value = 0;
    m.play();
    m.gain.gain.setTargetAtTime(volume, ctx.currentTime, fade / 4);
    this.music = m;
    this.musicKey = key;
  }

  stopMusic(fade = 1): void {
    const m = this.music;
    if (!m) return;
    m.gain.gain.setTargetAtTime(0, this.context.currentTime, fade / 4);
    setTimeout(() => m.isPlaying && m.stop(), fade * 1000 + 100);
    this.music = null;
    this.musicKey = null;
  }

  /** Coupe tous les effets sonores (changement de scène). */
  stopAll(): void {
    for (const v of [...this.voices2D, ...this.voices3D]) if (v.isPlaying) v.stop();
  }

  /** Met tout l'audio en pause (menu pause, onglet caché). */
  suspend(): Promise<void> {
    return this.context.suspend();
  }

  resume(): Promise<void> {
    return this.context.resume();
  }

  dispose(): void {
    this.stopAll();
    this.stopMusic(0);
    this.unlockCleanup();
  }
}
