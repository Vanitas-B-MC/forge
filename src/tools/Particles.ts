import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  NormalBlending,
  Points,
  ShaderMaterial,
  type Texture,
} from 'three';

export interface BurstOptions {
  count: number;
  position: { x: number; y: number; z: number };
  /** Vitesse de départ (m/s), aléatoire entre min et max. */
  speed?: [number, number];
  /** Direction privilégiée (sinon dans toutes les directions). */
  direction?: { x: number; y: number; z: number };
  /** Ouverture du cône autour de `direction` (0 = rayon, 1 = demi-sphère, 2 = sphère). */
  spread?: number;
  /** Durée de vie (s). */
  life?: [number, number];
  /** Taille en pixels à 1 m de distance... approximativement (taille monde × échelle). */
  size?: [number, number];
  /** Couleur de départ et d'arrivée. */
  colorStart?: Color | number | string;
  colorEnd?: Color | number | string;
  /** Gravité appliquée (1 = normale, négatif = monte comme de la fumée). */
  gravity?: number;
  /** Ralentissement (0 = aucun). */
  drag?: number;
}

const vertexShader = /* glsl */ `
attribute float aSize;
attribute float aAlpha;
attribute vec3 aColor;
varying float vAlpha;
varying vec3 vColor;
uniform float uScale;
void main() {
  vAlpha = aAlpha;
  vColor = aColor;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = aSize * uScale / max(-mv.z, 0.001);
  gl_Position = projectionMatrix * mv;
}`;

const fragmentShader = /* glsl */ `
uniform sampler2D uMap;
uniform bool uHasMap;
varying float vAlpha;
varying vec3 vColor;
void main() {
  vec2 p = gl_PointCoord - 0.5;
  float a = uHasMap ? texture2D(uMap, gl_PointCoord).a : smoothstep(0.5, 0.2, length(p));
  vec3 c = uHasMap ? texture2D(uMap, gl_PointCoord).rgb * vColor : vColor;
  if (a * vAlpha < 0.01) discard;
  gl_FragColor = vec4(c, a * vAlpha);
}`;

/**
 * Système de particules : un seul objet, un seul appel de dessin, des milliers de particules.
 * Simulation CPU sur tableaux typés (aucune allocation par frame).
 *
 * ```ts
 * const sparks = scene.track(new ParticleSystem(2000, { additive: true }));
 * scene.add(sparks.points);
 * sparks.burst({ count: 40, position: hit.point, colorStart: 0xffcc66, colorEnd: 0xff2200, speed: [2, 6] });
 * ```
 */
export class ParticleSystem {
  readonly points: Points;
  readonly capacity: number;
  private alive = 0;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private c0: Float32Array;
  private c1: Float32Array;
  private size: Float32Array;
  private size0: Float32Array;
  private alpha: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private grav: Float32Array;
  private drag: Float32Array;
  private geometry: BufferGeometry;
  /** Gravité de référence (m/s²). */
  gravity = -9.81;
  /** Les particules rapetissent en fin de vie. */
  shrink = true;

  constructor(capacity = 1000, options: { additive?: boolean; texture?: Texture; scale?: number } = {}) {
    this.capacity = capacity;
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.c0 = new Float32Array(capacity * 3);
    this.c1 = new Float32Array(capacity * 3);
    this.size = new Float32Array(capacity);
    this.size0 = new Float32Array(capacity);
    this.alpha = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.grav = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);

    this.geometry = new BufferGeometry();
    this.geometry.setAttribute('position', new BufferAttribute(this.pos, 3));
    this.geometry.setAttribute('aColor', new BufferAttribute(this.col, 3));
    this.geometry.setAttribute('aSize', new BufferAttribute(this.size, 1));
    this.geometry.setAttribute('aAlpha', new BufferAttribute(this.alpha, 1));
    this.geometry.setDrawRange(0, 0);

    const material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uScale: { value: options.scale ?? 300 },
        uMap: { value: options.texture ?? null },
        uHasMap: { value: !!options.texture },
      },
      transparent: true,
      depthWrite: false,
      blending: options.additive ? AdditiveBlending : NormalBlending,
    });
    this.points = new Points(this.geometry, material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 10;
  }

  get count(): number {
    return this.alive;
  }

  burst(o: BurstOptions): void {
    const cs = new Color(o.colorStart ?? 0xffffff);
    const ce = new Color(o.colorEnd ?? o.colorStart ?? 0xffffff);
    const [smin, smax] = o.speed ?? [1, 3];
    const [lmin, lmax] = o.life ?? [0.5, 1];
    const [zmin, zmax] = o.size ?? [0.1, 0.2];
    const spread = o.spread ?? 2;
    const d = o.direction;
    let dl = d ? Math.hypot(d.x, d.y, d.z) : 0;
    if (dl === 0) dl = 1;
    for (let n = 0; n < o.count && this.alive < this.capacity; n++) {
      const i = this.alive++;
      const i3 = i * 3;
      // Direction aléatoire sur la sphère, rapprochée de `direction` selon `spread`.
      const z = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - z * z);
      let vx = Math.cos(a) * r, vy = Math.sin(a) * r, vz = z;
      if (d) {
        const k = spread / 2;
        vx = d.x / dl + vx * k; vy = d.y / dl + vy * k; vz = d.z / dl + vz * k;
        const l = Math.hypot(vx, vy, vz) || 1;
        vx /= l; vy /= l; vz /= l;
      }
      const sp = smin + Math.random() * (smax - smin);
      this.pos[i3] = o.position.x; this.pos[i3 + 1] = o.position.y; this.pos[i3 + 2] = o.position.z;
      this.vel[i3] = vx * sp; this.vel[i3 + 1] = vy * sp; this.vel[i3 + 2] = vz * sp;
      this.c0[i3] = cs.r; this.c0[i3 + 1] = cs.g; this.c0[i3 + 2] = cs.b;
      this.c1[i3] = ce.r; this.c1[i3 + 1] = ce.g; this.c1[i3 + 2] = ce.b;
      this.col[i3] = cs.r; this.col[i3 + 1] = cs.g; this.col[i3 + 2] = cs.b;
      const life = lmin + Math.random() * (lmax - lmin);
      this.life[i] = this.maxLife[i] = life;
      this.size[i] = this.size0[i] = zmin + Math.random() * (zmax - zmin);
      this.alpha[i] = 1;
      this.grav[i] = o.gravity ?? 1;
      this.drag[i] = o.drag ?? 0;
    }
  }

  /** Émission continue : appelez chaque frame avec un taux (particules/s). */
  private emitAcc = 0;
  emit(rate: number, dt: number, o: Omit<BurstOptions, 'count'>): void {
    this.emitAcc += rate * dt;
    const n = Math.floor(this.emitAcc);
    if (n > 0) {
      this.emitAcc -= n;
      this.burst({ ...o, count: n });
    }
  }

  update(dt: number): void {
    const g = this.gravity * dt;
    let i = 0;
    while (i < this.alive) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.kill(i);
        continue; // la dernière particule a pris la place de i
      }
      const i3 = i * 3;
      const drag = 1 / (1 + this.drag[i] * dt);
      this.vel[i3] *= drag;
      this.vel[i3 + 1] = (this.vel[i3 + 1] + g * this.grav[i]) * drag;
      this.vel[i3 + 2] *= drag;
      this.pos[i3] += this.vel[i3] * dt;
      this.pos[i3 + 1] += this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] += this.vel[i3 + 2] * dt;
      const t = 1 - this.life[i] / this.maxLife[i];
      this.col[i3] = this.c0[i3] + (this.c1[i3] - this.c0[i3]) * t;
      this.col[i3 + 1] = this.c0[i3 + 1] + (this.c1[i3 + 1] - this.c0[i3 + 1]) * t;
      this.col[i3 + 2] = this.c0[i3 + 2] + (this.c1[i3 + 2] - this.c0[i3 + 2]) * t;
      this.alpha[i] = t < 0.8 ? 1 : 1 - (t - 0.8) / 0.2;
      if (this.shrink) this.size[i] = this.size0[i] * (1 - t * 0.6);
      i++;
    }
    this.geometry.setDrawRange(0, this.alive);
    if (this.alive === 0) return;
    for (const name of ['position', 'aColor', 'aSize', 'aAlpha']) {
      const attr = this.geometry.getAttribute(name) as BufferAttribute;
      attr.needsUpdate = true;
      // N'envoie au GPU que la partie utilisée.
      attr.clearUpdateRanges?.();
      attr.addUpdateRange?.(0, this.alive * attr.itemSize);
    }
  }

  private kill(i: number): void {
    const last = --this.alive;
    if (i === last) return;
    const i3 = i * 3, l3 = last * 3;
    for (const arr of [this.pos, this.vel, this.col, this.c0, this.c1]) {
      arr[i3] = arr[l3]; arr[i3 + 1] = arr[l3 + 1]; arr[i3 + 2] = arr[l3 + 2];
    }
    for (const arr of [this.size, this.size0, this.alpha, this.life, this.maxLife, this.grav, this.drag]) arr[i] = arr[last];
  }

  clear(): void {
    this.alive = 0;
    this.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    this.points.removeFromParent();
    this.geometry.dispose();
    (this.points.material as ShaderMaterial).dispose();
  }
}
