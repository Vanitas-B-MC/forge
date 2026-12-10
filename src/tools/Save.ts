/**
 * Sauvegardes locales versionnées, avec emplacements (slots) et migrations.
 *
 * ```ts
 * interface SaveData { level: number; gold: number; inventory: string[] }
 * const saves = new SaveSystem<SaveData>({
 *   key: 'abysse',
 *   version: 2,
 *   defaults: () => ({ level: 1, gold: 0, inventory: [] }),
 *   migrations: { 2: (old) => ({ ...old, inventory: [] }) }, // v1 → v2
 * });
 * const data = saves.load('slot1');   // données par défaut si rien n'existe
 * data.gold += 10;
 * saves.save('slot1', data);
 * ```
 *
 * Robuste : stockage indisponible (navigation privée), JSON corrompu ou quota dépassé
 * ne font jamais planter le jeu.
 */

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export interface SaveOptions<T> {
  /** Préfixe unique au jeu (évite les collisions entre jeux sur le même domaine, ex: GitHub Pages). */
  key: string;
  version: number;
  defaults: () => T;
  /** `migrations[n]` transforme une sauvegarde de version n-1 en version n. */
  migrations?: Record<number, (data: any) => any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  storage?: StorageLike;
}

export interface SlotInfo {
  slot: string;
  savedAt: number;
  version: number;
}

interface Envelope {
  v: number;
  t: number;
  d: unknown;
}

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  get length() { return this.map.size; }
}

function defaultStorage(): StorageLike {
  try {
    const s = globalThis.localStorage;
    const probe = '__forge_probe__';
    s.setItem(probe, '1');
    s.removeItem(probe);
    return s;
  } catch {
    return new MemoryStorage(); // navigation privée / stockage bloqué
  }
}

export class SaveSystem<T> {
  private storage: StorageLike;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Dernière erreur rencontrée (quota, JSON corrompu...), pour l'afficher au joueur. */
  lastError: string | null = null;

  constructor(private readonly options: SaveOptions<T>) {
    this.storage = options.storage ?? defaultStorage();
  }

  private k(slot: string): string {
    return `${this.options.key}:save:${slot}`;
  }

  exists(slot = 'auto'): boolean {
    return this.storage.getItem(this.k(slot)) !== null;
  }

  /** Charge un slot ; renvoie les valeurs par défaut s'il est vide ou illisible. */
  load(slot = 'auto'): T {
    const raw = this.storage.getItem(this.k(slot));
    if (raw === null) return this.options.defaults();
    try {
      return this.decode(raw);
    } catch (err) {
      this.lastError = `Sauvegarde « ${slot} » illisible : ${(err as Error).message}`;
      return this.options.defaults();
    }
  }

  save(slot: string, data: T): boolean {
    const env: Envelope = { v: this.options.version, t: Date.now(), d: data };
    try {
      this.storage.setItem(this.k(slot), JSON.stringify(env));
      this.lastError = null;
      return true;
    } catch (err) {
      this.lastError = `Échec de la sauvegarde : ${(err as Error).message}`;
      return false;
    }
  }

  delete(slot: string): void {
    this.storage.removeItem(this.k(slot));
  }

  /** Liste les slots existants, du plus récent au plus ancien. */
  list(): SlotInfo[] {
    const prefix = `${this.options.key}:save:`;
    const out: SlotInfo[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const key = this.storage.key(i);
      if (!key?.startsWith(prefix)) continue;
      try {
        const env = JSON.parse(this.storage.getItem(key)!) as Envelope;
        out.push({ slot: key.slice(prefix.length), savedAt: env.t, version: env.v });
      } catch {
        /* slot corrompu ignoré */
      }
    }
    return out.sort((a, b) => b.savedAt - a.savedAt);
  }

  /** Sauvegarde automatique toutes les `seconds` secondes (et à la fermeture de l'onglet). */
  autosave(getData: () => T, seconds = 30, slot = 'auto'): () => void {
    this.stopAutosave();
    const doSave = () => this.save(slot, getData());
    this.timer = setInterval(doSave, seconds * 1000);
    const onHide = () => document.visibilityState === 'hidden' && doSave();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onHide);
      window.addEventListener('pagehide', doSave);
    }
    const stop = () => {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onHide);
        window.removeEventListener('pagehide', doSave);
      }
    };
    this.stopAutosave = stop;
    return stop;
  }

  stopAutosave(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Export texte (bouton « exporter ma sauvegarde », transfert entre navigateurs). */
  export(slot = 'auto'): string | null {
    const raw = this.storage.getItem(this.k(slot));
    return raw === null ? null : btoa(unescape(encodeURIComponent(raw)));
  }

  /** Import d'un export ; renvoie false si le texte est invalide. */
  import(text: string, slot = 'auto'): boolean {
    try {
      const raw = decodeURIComponent(escape(atob(text.trim())));
      this.decode(raw); // validation
      this.storage.setItem(this.k(slot), raw);
      return true;
    } catch (err) {
      this.lastError = `Import impossible : ${(err as Error).message}`;
      return false;
    }
  }

  private decode(raw: string): T {
    const env = JSON.parse(raw) as Envelope;
    if (typeof env !== 'object' || env === null || typeof env.v !== 'number') throw new Error('format inconnu');
    let data = env.d;
    if (env.v > this.options.version) throw new Error(`version ${env.v} plus récente que le jeu (${this.options.version})`);
    for (let v = env.v + 1; v <= this.options.version; v++) {
      const m = this.options.migrations?.[v];
      if (m) data = m(data);
    }
    // Les champs ajoutés depuis reçoivent leur valeur par défaut.
    const defaults = this.options.defaults();
    if (defaults && typeof defaults === 'object' && !Array.isArray(defaults) && data && typeof data === 'object') {
      return { ...defaults, ...(data as object) } as T;
    }
    return data as T;
  }
}
