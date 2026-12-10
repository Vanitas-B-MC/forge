import {
  AudioLoader,
  LoadingManager,
  Mesh,
  NearestFilter,
  RepeatWrapping,
  SRGBColorSpace,
  TextureLoader,
  type Material,
  type Object3D,
  type Texture,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';

/**
 * Chargement et cache des ressources.
 *
 * - Chaque URL n'est chargée qu'une fois (les appels simultanés partagent la même promesse).
 * - `loadManifest` charge un lot avec progression (écran de chargement).
 * - `instantiate` clone un modèle glTF (compatible squelettes animés) sans recharger.
 *
 * ```ts
 * await assets.loadManifest({
 *   hero: { type: 'gltf', url: 'models/hero.glb' },
 *   grass: { type: 'texture', url: 'textures/grass.png', repeat: true },
 *   step: { type: 'audio', url: 'sfx/step.ogg' },
 * }, (p) => bar.style.width = `${p * 100}%`);
 * scene.add(assets.instantiate('hero'));
 * ```
 */

export type AssetDescriptor =
  | { type: 'gltf'; url: string }
  | { type: 'texture'; url: string; srgb?: boolean; repeat?: boolean; pixelated?: boolean }
  | { type: 'audio'; url: string }
  | { type: 'json'; url: string }
  | { type: 'text'; url: string };

export type Manifest = Record<string, AssetDescriptor>;

export interface AssetsOptions {
  /** Préfixe ajouté aux URL relatives (ex: `./assets/`). */
  baseUrl?: string;
  /** Dossier des décodeurs Draco (ex: `./draco/`) pour les .glb compressés. Désactivé si absent. */
  dracoPath?: string;
}

export class Assets {
  readonly manager = new LoadingManager();
  private cache = new Map<string, Promise<unknown>>();
  private byKey = new Map<string, unknown>();
  private gltfLoader: GLTFLoader;
  private textureLoader: TextureLoader;
  private audioLoader: AudioLoader;
  private readonly baseUrl: string;

  constructor(options: AssetsOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.gltfLoader = new GLTFLoader(this.manager);
    if (options.dracoPath) {
      const draco = new DRACOLoader(this.manager);
      draco.setDecoderPath(options.dracoPath);
      this.gltfLoader.setDRACOLoader(draco);
    }
    this.textureLoader = new TextureLoader(this.manager);
    this.audioLoader = new AudioLoader(this.manager);
  }

  private resolve(url: string): string {
    return /^(https?:|data:|blob:|\/)/.test(url) ? url : this.baseUrl + url;
  }

  private once<T>(cacheKey: string, load: () => Promise<T>): Promise<T> {
    let p = this.cache.get(cacheKey) as Promise<T> | undefined;
    if (!p) {
      p = load().catch((err) => {
        this.cache.delete(cacheKey); // permet de réessayer
        throw new Error(`[Forge Assets] Échec du chargement de ${cacheKey}: ${err?.message ?? err}`);
      });
      this.cache.set(cacheKey, p);
    }
    return p;
  }

  loadGLTF(url: string): Promise<GLTF> {
    const u = this.resolve(url);
    return this.once(`gltf:${u}`, () => this.gltfLoader.loadAsync(u));
  }

  loadTexture(url: string, opts: { srgb?: boolean; repeat?: boolean; pixelated?: boolean } = {}): Promise<Texture> {
    const u = this.resolve(url);
    return this.once(`tex:${u}:${opts.srgb !== false}:${!!opts.repeat}:${!!opts.pixelated}`, async () => {
      const tex = await this.textureLoader.loadAsync(u);
      if (opts.srgb !== false) tex.colorSpace = SRGBColorSpace;
      if (opts.repeat) tex.wrapS = tex.wrapT = RepeatWrapping;
      if (opts.pixelated) {
        // Look pixel art / PS1 : pas de filtrage.
        tex.magFilter = NearestFilter;
        tex.minFilter = NearestFilter;
        tex.generateMipmaps = false;
      }
      return tex;
    });
  }

  loadAudio(url: string): Promise<AudioBuffer> {
    const u = this.resolve(url);
    return this.once(`audio:${u}`, () => this.audioLoader.loadAsync(u));
  }

  loadJSON<T = unknown>(url: string): Promise<T> {
    const u = this.resolve(url);
    return this.once(`json:${u}`, async () => {
      const r = await fetch(u);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return (await r.json()) as T;
    });
  }

  loadText(url: string): Promise<string> {
    const u = this.resolve(url);
    return this.once(`text:${u}`, async () => {
      const r = await fetch(u);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    });
  }

  load(desc: AssetDescriptor): Promise<unknown> {
    switch (desc.type) {
      case 'gltf':
        return this.loadGLTF(desc.url);
      case 'texture':
        return this.loadTexture(desc.url, desc);
      case 'audio':
        return this.loadAudio(desc.url);
      case 'json':
        return this.loadJSON(desc.url);
      case 'text':
        return this.loadText(desc.url);
    }
  }

  /** Charge un lot nommé. `onProgress` reçoit une valeur de 0 à 1. */
  async loadManifest(manifest: Manifest, onProgress?: (progress: number) => void): Promise<void> {
    const entries = Object.entries(manifest);
    if (entries.length === 0) {
      onProgress?.(1);
      return;
    }
    let done = 0;
    await Promise.all(
      entries.map(async ([key, desc]) => {
        const value = await this.load(desc);
        this.byKey.set(key, value);
        done++;
        onProgress?.(done / entries.length);
      }),
    );
  }

  /** Enregistre une ressource créée par code (texture procédurale, son synthétisé...). */
  set(key: string, value: unknown): void {
    this.byKey.set(key, value);
  }

  has(key: string): boolean {
    return this.byKey.has(key);
  }

  get<T>(key: string): T {
    if (!this.byKey.has(key)) throw new Error(`[Forge Assets] Ressource inconnue : "${key}"`);
    return this.byKey.get(key) as T;
  }

  gltf(key: string): GLTF {
    return this.get<GLTF>(key);
  }

  texture(key: string): Texture {
    return this.get<Texture>(key);
  }

  audio(key: string): AudioBuffer {
    return this.get<AudioBuffer>(key);
  }

  /**
   * Clone la scène d'un glTF chargé. Géométries et matériaux sont partagés (économie mémoire) ;
   * passer `cloneMaterials: true` pour modifier les couleurs d'une instance seulement.
   */
  instantiate(key: string, options: { castShadow?: boolean; receiveShadow?: boolean; cloneMaterials?: boolean } = {}): Object3D {
    const root = cloneSkinned(this.gltf(key).scene);
    root.traverse((o: Object3D) => {
      if (o instanceof Mesh) {
        if (options.castShadow !== undefined) o.castShadow = options.castShadow;
        if (options.receiveShadow !== undefined) o.receiveShadow = options.receiveShadow;
        if (options.cloneMaterials) {
          o.material = Array.isArray(o.material) ? o.material.map((m: Material) => m.clone()) : o.material.clone();
        }
      }
    });
    return root;
  }

  /** Oublie une ressource (et libère la mémoire GPU des textures). */
  unload(key: string): void {
    const v = this.byKey.get(key) as { dispose?: () => void } | undefined;
    v?.dispose?.();
    this.byKey.delete(key);
  }
}

/** Libère récursivement géométries, matériaux et textures d'un objet (à appeler quand on le retire pour de bon). */
export function disposeObject(root: Object3D): void {
  root.traverse((o: Object3D) => {
    const light = o as Object3D & { isLight?: boolean; dispose?: () => void };
    if (light.isLight) light.dispose?.(); // libère les shadow maps
    const mesh = o as Mesh;
    mesh.geometry?.dispose();
    const mats: Material[] = mesh.material ? (Array.isArray(mesh.material) ? mesh.material : [mesh.material]) : [];
    for (const m of mats) {
      for (const value of Object.values(m)) {
        if (value && typeof value === 'object' && (value as Texture).isTexture) (value as Texture).dispose();
      }
      m.dispose();
    }
  });
}
