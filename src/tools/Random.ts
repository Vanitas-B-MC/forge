/**
 * Aléatoire déterministe (graine) + bruit de Simplex 2D/3D, fBm, bruit « ridged », domain warping.
 * Même graine = même monde : indispensable pour la génération procédurale (Backrooms, terrain, donjons).
 */

/** Hash d'une chaîne en graine 32 bits (« abysse-niveau-3 » → nombre). */
export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Hash rapide de coordonnées entières (utile pour décider « y a-t-il un objet dans cette case ? »). */
export function hash2(x: number, y: number, seed = 0): number {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) + Math.imul(seed | 0, 2147483647)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Générateur pseudo-aléatoire rapide (mulberry32). */
export class Random {
  private state: number;

  constructor(seed: number | string = Date.now()) {
    this.state = (typeof seed === 'string' ? hashString(seed) : seed) >>> 0;
  }

  /** Nombre dans [0, 1). */
  next(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Flottant dans [min, max). */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** Entier dans [min, max] (inclus). */
  int(min: number, max: number): number {
    return Math.floor(this.range(min, max + 1));
  }

  chance(probability: number): boolean {
    return this.next() < probability;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)];
  }

  /** Choix pondéré : `weighted([['commun', 70], ['rare', 25], ['légendaire', 5]])`. */
  weighted<T>(entries: readonly (readonly [T, number])[]): T {
    const total = entries.reduce((s, e) => s + e[1], 0);
    let r = this.next() * total;
    for (const [item, w] of entries) {
      r -= w;
      if (r < 0) return item;
    }
    return entries[entries.length - 1][0];
  }

  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i--) {
      const j = Math.floor(this.next() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }

  /** Loi normale (Box–Muller). */
  gaussian(mean = 0, std = 1): number {
    const u = 1 - this.next();
    const v = this.next();
    return mean + std * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** Point uniforme dans un disque. */
  inCircle(radius = 1): { x: number; y: number } {
    const r = radius * Math.sqrt(this.next());
    const a = this.next() * Math.PI * 2;
    return { x: Math.cos(a) * r, y: Math.sin(a) * r };
  }

  /** Direction uniforme sur la sphère. */
  onSphere(): { x: number; y: number; z: number } {
    const z = this.range(-1, 1);
    const a = this.next() * Math.PI * 2;
    const r = Math.sqrt(1 - z * z);
    return { x: Math.cos(a) * r, y: Math.sin(a) * r, z };
  }

  /** Sous-générateur indépendant (ex: un par chunk). */
  fork(salt: number | string): Random {
    const s = typeof salt === 'string' ? hashString(salt) : salt;
    return new Random((this.state ^ Math.imul(s >>> 0, 2654435761)) >>> 0);
  }
}

// ---------------------------------------------------------------------------------------------
// Simplex noise (d'après Stefan Gustavson, domaine public)
// ---------------------------------------------------------------------------------------------

const GRAD3 = new Float32Array([1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1, 0, 1, 0, 1, -1, 0, 1, 1, 0, -1, -1, 0, -1, 0, 1, 1, 0, -1, 1, 0, 1, -1, 0, -1, -1]);
const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;
const F3 = 1 / 3;
const G3 = 1 / 6;

export interface FbmOptions {
  octaves?: number;
  /** Multiplicateur de fréquence par octave. */
  lacunarity?: number;
  /** Multiplicateur d'amplitude par octave. */
  gain?: number;
  frequency?: number;
}

export class Noise {
  private perm = new Uint8Array(512);
  private permMod12 = new Uint8Array(512);

  constructor(seed: number | string = 1337) {
    const rng = new Random(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = Math.floor(rng.next() * (i + 1));
      [p[i], p[j]] = [p[j], p[i]];
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
      this.permMod12[i] = this.perm[i] % 12;
    }
  }

  /** Bruit 2D dans [-1, 1]. */
  noise2(x: number, y: number): number {
    const perm = this.perm, pm = this.permMod12;
    const s = (x + y) * F2;
    const i = Math.floor(x + s), j = Math.floor(y + s);
    const t = (i + j) * G2;
    const x0 = x - (i - t), y0 = y - (j - t);
    const i1 = x0 > y0 ? 1 : 0, j1 = x0 > y0 ? 0 : 1;
    const x1 = x0 - i1 + G2, y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2, y2 = y0 - 1 + 2 * G2;
    const ii = i & 255, jj = j & 255;
    let n = 0;
    let t0 = 0.5 - x0 * x0 - y0 * y0;
    if (t0 > 0) {
      const g = pm[ii + perm[jj]] * 3;
      t0 *= t0;
      n += t0 * t0 * (GRAD3[g] * x0 + GRAD3[g + 1] * y0);
    }
    let t1 = 0.5 - x1 * x1 - y1 * y1;
    if (t1 > 0) {
      const g = pm[ii + i1 + perm[jj + j1]] * 3;
      t1 *= t1;
      n += t1 * t1 * (GRAD3[g] * x1 + GRAD3[g + 1] * y1);
    }
    let t2 = 0.5 - x2 * x2 - y2 * y2;
    if (t2 > 0) {
      const g = pm[ii + 1 + perm[jj + 1]] * 3;
      t2 *= t2;
      n += t2 * t2 * (GRAD3[g] * x2 + GRAD3[g + 1] * y2);
    }
    return 70 * n;
  }

  /** Bruit 3D dans [-1, 1] (grottes, nuages, animation 2D + temps). */
  noise3(x: number, y: number, z: number): number {
    const perm = this.perm, pm = this.permMod12;
    const s = (x + y + z) * F3;
    const i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s);
    const t = (i + j + k) * G3;
    const x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t);
    let i1, j1, k1, i2, j2, k2;
    if (x0 >= y0) {
      if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
      else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
      else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
    } else {
      if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
      else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
      else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    }
    const x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3;
    const x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3;
    const x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3;
    const ii = i & 255, jj = j & 255, kk = k & 255;
    const corner = (tx: number, ty: number, tz: number, gi: number) => {
      let tt = 0.6 - tx * tx - ty * ty - tz * tz;
      if (tt < 0) return 0;
      const g = gi * 3;
      tt *= tt;
      return tt * tt * (GRAD3[g] * tx + GRAD3[g + 1] * ty + GRAD3[g + 2] * tz);
    };
    const n =
      corner(x0, y0, z0, pm[ii + perm[jj + perm[kk]]]) +
      corner(x1, y1, z1, pm[ii + i1 + perm[jj + j1 + perm[kk + k1]]]) +
      corner(x2, y2, z2, pm[ii + i2 + perm[jj + j2 + perm[kk + k2]]]) +
      corner(x3, y3, z3, pm[ii + 1 + perm[jj + 1 + perm[kk + 1]]]);
    return 32 * n;
  }

  /** Bruit fractal 2D (somme d'octaves), normalisé dans ~[-1, 1]. Relief naturel. */
  fbm2(x: number, y: number, o: FbmOptions = {}): number {
    const octaves = o.octaves ?? 5, lac = o.lacunarity ?? 2, gain = o.gain ?? 0.5;
    let f = o.frequency ?? 1, a = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += a * this.noise2(x * f, y * f);
      norm += a;
      f *= lac;
      a *= gain;
    }
    return sum / norm;
  }

  fbm3(x: number, y: number, z: number, o: FbmOptions = {}): number {
    const octaves = o.octaves ?? 5, lac = o.lacunarity ?? 2, gain = o.gain ?? 0.5;
    let f = o.frequency ?? 1, a = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += a * this.noise3(x * f, y * f, z * f);
      norm += a;
      f *= lac;
      a *= gain;
    }
    return sum / norm;
  }

  /** Bruit « ridged » dans [0, 1] : crêtes de montagnes, canyons, fissures. */
  ridged2(x: number, y: number, o: FbmOptions = {}): number {
    const octaves = o.octaves ?? 5, lac = o.lacunarity ?? 2, gain = o.gain ?? 0.5;
    let f = o.frequency ?? 1, a = 1, sum = 0, norm = 0;
    for (let i = 0; i < octaves; i++) {
      const n = 1 - Math.abs(this.noise2(x * f, y * f));
      sum += a * n * n;
      norm += a;
      f *= lac;
      a *= gain;
    }
    return sum / norm;
  }

  /** Domain warping : déforme les coordonnées par du bruit (formes organiques, îles, roches). */
  warp2(x: number, y: number, strength = 1, o: FbmOptions = {}): number {
    const qx = this.fbm2(x + 5.2, y + 1.3, o);
    const qy = this.fbm2(x + 1.7, y + 9.2, o);
    return this.fbm2(x + strength * qx, y + strength * qy, o);
  }
}
