import { AdditiveBlending, BufferAttribute, BufferGeometry, Color, DoubleSide, Mesh, NormalBlending, ShaderMaterial, type ColorRepresentation } from 'three';

export interface TrailOptions {
  /** Nombre maximal d'échantillons conservés. */
  maxPoints?: number;
  /** Durée de vie d'un échantillon (s) : longueur de la traînée. */
  lifetime?: number;
  color?: ColorRepresentation;
  /** Couleur au bout de la traînée (dégradé). */
  colorEnd?: ColorRepresentation;
  opacity?: number;
  additive?: boolean;
}

const vertexShader = /* glsl */ `
attribute float aAge;
attribute float aEdge;
varying float vAge;
varying float vEdge;
void main() {
  vAge = aAge;
  vEdge = aEdge;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;

const fragmentShader = /* glsl */ `
uniform vec3 uColor;
uniform vec3 uColorEnd;
uniform float uOpacity;
varying float vAge;
varying float vEdge;
void main() {
  float fade = 1.0 - vAge;
  // Plus intense près de la pointe de la lame (vEdge = 1).
  float a = fade * fade * mix(0.25, 1.0, vEdge) * uOpacity;
  if (a < 0.01) discard;
  gl_FragColor = vec4(mix(uColorEnd, uColor, fade), a);
}`;

/**
 * Traînée en ruban entre deux points qui bougent (base et pointe d'une lame, ailes, projectile...).
 * Tout est en coordonnées monde : ajoutez `trail.mesh` à la racine de la scène.
 *
 * ```ts
 * const trail = new Trail({ color: 0xffd27a, lifetime: 0.18 });
 * scene.add(trail.mesh);
 * // chaque frame :
 * trail.update(dt, bladeBase.getWorldPosition(a), bladeTip.getWorldPosition(b), attacking);
 * ```
 */
export class Trail {
  readonly mesh: Mesh;
  lifetime: number;
  private readonly max: number;
  private base: Float32Array;
  private tip: Float32Array;
  private age: Float32Array;
  private count = 0;
  private positions: Float32Array;
  private ages: Float32Array;
  private geometry: BufferGeometry;
  private material: ShaderMaterial;

  constructor(o: TrailOptions = {}) {
    this.max = o.maxPoints ?? 24;
    this.lifetime = o.lifetime ?? 0.2;
    this.base = new Float32Array(this.max * 3);
    this.tip = new Float32Array(this.max * 3);
    this.age = new Float32Array(this.max);
    this.positions = new Float32Array(this.max * 2 * 3);
    this.ages = new Float32Array(this.max * 2);
    const edge = new Float32Array(this.max * 2);
    for (let i = 0; i < this.max; i++) edge[i * 2 + 1] = 1;
    const index: number[] = [];
    for (let i = 0; i < this.max - 1; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      index.push(a, b, c, b, d, c);
    }
    this.geometry = new BufferGeometry();
    this.geometry.setAttribute('position', new BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('aAge', new BufferAttribute(this.ages, 1));
    this.geometry.setAttribute('aEdge', new BufferAttribute(edge, 1));
    this.geometry.setIndex(index);
    this.geometry.setDrawRange(0, 0);
    this.material = new ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        uColor: { value: new Color(o.color ?? 0xffffff) },
        uColorEnd: { value: new Color(o.colorEnd ?? o.color ?? 0xffffff) },
        uOpacity: { value: o.opacity ?? 0.9 },
      },
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      blending: o.additive === false ? NormalBlending : AdditiveBlending,
    });
    this.mesh = new Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.raycast = () => {};
  }

  setColor(color: ColorRepresentation, colorEnd?: ColorRepresentation): void {
    (this.material.uniforms.uColor.value as Color).set(color);
    (this.material.uniforms.uColorEnd.value as Color).set(colorEnd ?? color);
  }

  /** Ajoute un échantillon si `emitting`, fait vieillir les autres, reconstruit le ruban. */
  update(dt: number, base: { x: number; y: number; z: number }, tip: { x: number; y: number; z: number }, emitting: boolean): void {
    // Vieillissement et retrait des échantillons expirés (les plus anciens sont à la fin).
    for (let i = 0; i < this.count; i++) this.age[i] += dt;
    while (this.count > 0 && this.age[this.count - 1] >= this.lifetime) this.count--;

    if (emitting) {
      // Décalage : l'échantillon 0 est toujours le plus récent.
      const n = Math.min(this.count, this.max - 1);
      this.base.copyWithin(3, 0, n * 3);
      this.tip.copyWithin(3, 0, n * 3);
      this.age.copyWithin(1, 0, n);
      this.base[0] = base.x; this.base[1] = base.y; this.base[2] = base.z;
      this.tip[0] = tip.x; this.tip[1] = tip.y; this.tip[2] = tip.z;
      this.age[0] = 0;
      this.count = n + 1;
    }

    for (let i = 0; i < this.count; i++) {
      const p = i * 6, s = i * 3;
      this.positions[p] = this.base[s]; this.positions[p + 1] = this.base[s + 1]; this.positions[p + 2] = this.base[s + 2];
      this.positions[p + 3] = this.tip[s]; this.positions[p + 4] = this.tip[s + 1]; this.positions[p + 5] = this.tip[s + 2];
      const a = this.age[i] / this.lifetime;
      this.ages[i * 2] = a;
      this.ages[i * 2 + 1] = a;
    }
    this.geometry.setDrawRange(0, this.count >= 2 ? (this.count - 1) * 6 : 0);
    (this.geometry.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (this.geometry.getAttribute('aAge') as BufferAttribute).needsUpdate = true;
  }

  clear(): void {
    this.count = 0;
    this.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.material.dispose();
  }
}
