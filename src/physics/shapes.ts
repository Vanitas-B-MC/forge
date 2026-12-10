import { closestPointOnTriangle, type AABB, type XYZ, Vec3 } from './vec';

/**
 * Formes de collision.
 *
 * - `sphere`, `capsule` (verticale, axe Y) et `box` (alignée sur les axes) : corps statiques ou mobiles.
 * - `heightfield` (terrain) et `trimesh` (décor en triangles) : corps statiques uniquement.
 *
 * Note : la physique est de type « arcade » (pas de rotation des corps). Idéale pour des personnages,
 * projectiles, caisses, ennemis, décors. Pour des objets qui roulent et basculent de façon réaliste,
 * la même API peut être branchée plus tard sur Rapier.
 */

export interface SphereShape {
  type: 'sphere';
  radius: number;
}

export interface CapsuleShape {
  type: 'capsule';
  radius: number;
  /** Demi-longueur de la partie cylindrique. Hauteur totale = 2 * (halfHeight + radius). */
  halfHeight: number;
}

export interface BoxShape {
  type: 'box';
  halfExtents: XYZ;
}

export interface HeightfieldShape {
  type: 'heightfield';
  field: Heightfield;
}

export interface TriMeshShape {
  type: 'trimesh';
  mesh: TriMesh;
}

export type Shape = SphereShape | CapsuleShape | BoxShape | HeightfieldShape | TriMeshShape;

export const Shapes = {
  sphere: (radius: number): SphereShape => ({ type: 'sphere', radius }),
  /** Capsule à partir de sa hauteur totale (pieds à la tête). */
  capsule: (radius: number, totalHeight: number): CapsuleShape => ({
    type: 'capsule',
    radius,
    halfHeight: Math.max(0, totalHeight / 2 - radius),
  }),
  box: (hx: number, hy: number, hz: number): BoxShape => ({ type: 'box', halfExtents: { x: hx, y: hy, z: hz } }),
  heightfield: (field: Heightfield): HeightfieldShape => ({ type: 'heightfield', field }),
  trimesh: (mesh: TriMesh): TriMeshShape => ({ type: 'trimesh', mesh }),
};

/** Sphère et capsule sont traitées pareil : un segment vertical « gonflé » d'un rayon. */
export const isRound = (s: Shape): s is SphereShape | CapsuleShape => s.type === 'sphere' || s.type === 'capsule';
export const halfHeightOf = (s: SphereShape | CapsuleShape): number => (s.type === 'capsule' ? s.halfHeight : 0);

export function computeAabb(shape: Shape, p: XYZ, out: AABB): AABB {
  switch (shape.type) {
    case 'sphere':
    case 'capsule': {
      const r = shape.radius;
      const h = halfHeightOf(shape) + r;
      out.minX = p.x - r; out.maxX = p.x + r;
      out.minY = p.y - h; out.maxY = p.y + h;
      out.minZ = p.z - r; out.maxZ = p.z + r;
      return out;
    }
    case 'box': {
      const e = shape.halfExtents;
      out.minX = p.x - e.x; out.maxX = p.x + e.x;
      out.minY = p.y - e.y; out.maxY = p.y + e.y;
      out.minZ = p.z - e.z; out.maxZ = p.z + e.z;
      return out;
    }
    case 'heightfield': {
      const f = shape.field;
      out.minX = p.x + f.originX; out.maxX = out.minX + (f.cols - 1) * f.cellSize;
      out.minZ = p.z + f.originZ; out.maxZ = out.minZ + (f.rows - 1) * f.cellSize;
      out.minY = p.y + f.minHeight; out.maxY = p.y + f.maxHeight;
      return out;
    }
    case 'trimesh': {
      const b = shape.mesh.bounds;
      out.minX = p.x + b.minX; out.maxX = p.x + b.maxX;
      out.minY = p.y + b.minY; out.maxY = p.y + b.maxY;
      out.minZ = p.z + b.minZ; out.maxZ = p.z + b.maxZ;
      return out;
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Heightfield
// ---------------------------------------------------------------------------------------------

/**
 * Terrain en grille de hauteurs. `heights[row * cols + col]`, col sur X, row sur Z.
 * Chaque cellule est coupée en deux triangles par la diagonale (col+1,row)-(col,row+1),
 * exactement comme le maillage généré par `createTerrain`.
 */
export class Heightfield {
  readonly minHeight: number;
  readonly maxHeight: number;

  constructor(
    readonly heights: Float32Array,
    readonly cols: number,
    readonly rows: number,
    readonly cellSize: number,
    /** Coin min (X, Z) en coordonnées locales du corps. */
    readonly originX = -((cols - 1) * cellSize) / 2,
    readonly originZ = -((rows - 1) * cellSize) / 2,
  ) {
    if (heights.length !== cols * rows) throw new Error('[Forge Physics] Heightfield : taille incohérente');
    let min = Infinity;
    let max = -Infinity;
    for (const h of heights) {
      if (h < min) min = h;
      if (h > max) max = h;
    }
    this.minHeight = min;
    this.maxHeight = max;
  }

  get width(): number {
    return (this.cols - 1) * this.cellSize;
  }

  get depth(): number {
    return (this.rows - 1) * this.cellSize;
  }

  private h(col: number, row: number): number {
    return this.heights[row * this.cols + col];
  }

  /** Coordonnées locales → hauteur (ou NaN hors du terrain). Remplit `normal` si fourni. */
  sample(x: number, z: number, normal?: Vec3): number {
    const fx = (x - this.originX) / this.cellSize;
    const fz = (z - this.originZ) / this.cellSize;
    if (fx < 0 || fz < 0 || fx > this.cols - 1 || fz > this.rows - 1) return NaN;
    const col = Math.min(Math.floor(fx), this.cols - 2);
    const row = Math.min(Math.floor(fz), this.rows - 2);
    const u = fx - col;
    const v = fz - row;
    const h00 = this.h(col, row);
    const h10 = this.h(col + 1, row);
    const h01 = this.h(col, row + 1);
    const h11 = this.h(col + 1, row + 1);
    const cs = this.cellSize;
    let height: number;
    if (u + v <= 1) {
      height = h00 + (h10 - h00) * u + (h01 - h00) * v;
      normal?.set(-(h10 - h00) / cs, 1, -(h01 - h00) / cs).normalize();
    } else {
      height = h11 + (h01 - h11) * (1 - u) + (h10 - h11) * (1 - v);
      normal?.set(-(h11 - h01) / cs, 1, -(h11 - h10) / cs).normalize();
    }
    return height;
  }
}

// ---------------------------------------------------------------------------------------------
// TriMesh
// ---------------------------------------------------------------------------------------------

/**
 * Maillage de triangles statique (murs, bâtiments, niveaux importés) avec grille d'accélération.
 * Construit en général via `trimeshFromObject(object3d)`.
 */
export class TriMesh {
  readonly bounds: AABB;
  readonly triangleCount: number;
  private grid = new Map<number, number[]>();
  private stamp: Uint32Array;
  private stampId = 0;
  readonly cellSize: number;

  constructor(
    readonly positions: Float32Array,
    readonly indices: Uint32Array,
    cellSize?: number,
  ) {
    this.triangleCount = indices.length / 3;
    this.stamp = new Uint32Array(this.triangleCount);
    const b: AABB = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
    for (let i = 0; i < positions.length; i += 3) {
      b.minX = Math.min(b.minX, positions[i]); b.maxX = Math.max(b.maxX, positions[i]);
      b.minY = Math.min(b.minY, positions[i + 1]); b.maxY = Math.max(b.maxY, positions[i + 1]);
      b.minZ = Math.min(b.minZ, positions[i + 2]); b.maxZ = Math.max(b.maxZ, positions[i + 2]);
    }
    this.bounds = b;
    // Taille de cellule automatique : ~ racine cubique du volume / triangles, bornée.
    const size = Math.max(b.maxX - b.minX, b.maxY - b.minY, b.maxZ - b.minZ, 1);
    this.cellSize = cellSize ?? Math.max(1, Math.min(8, size / Math.cbrt(Math.max(1, this.triangleCount)) * 1.5));
    this.build();
  }

  private key(ix: number, iy: number, iz: number): number {
    // Clé entière unique pour |i| < 1024 sur chaque axe.
    return ((ix + 1024) * 2048 + (iy + 1024)) * 2048 + (iz + 1024);
  }

  private build(): void {
    const p = this.positions;
    const cs = this.cellSize;
    for (let t = 0; t < this.triangleCount; t++) {
      const i0 = this.indices[t * 3] * 3, i1 = this.indices[t * 3 + 1] * 3, i2 = this.indices[t * 3 + 2] * 3;
      const x0 = Math.floor(Math.min(p[i0], p[i1], p[i2]) / cs), x1 = Math.floor(Math.max(p[i0], p[i1], p[i2]) / cs);
      const y0 = Math.floor(Math.min(p[i0 + 1], p[i1 + 1], p[i2 + 1]) / cs), y1 = Math.floor(Math.max(p[i0 + 1], p[i1 + 1], p[i2 + 1]) / cs);
      const z0 = Math.floor(Math.min(p[i0 + 2], p[i1 + 2], p[i2 + 2]) / cs), z1 = Math.floor(Math.max(p[i0 + 2], p[i1 + 2], p[i2 + 2]) / cs);
      for (let x = x0; x <= x1; x++)
        for (let y = y0; y <= y1; y++)
          for (let z = z0; z <= z1; z++) {
            const k = this.key(x, y, z);
            let list = this.grid.get(k);
            if (!list) this.grid.set(k, (list = []));
            list.push(t);
          }
    }
  }

  /** Lit les sommets du triangle `t` dans a, b, c. */
  triangle(t: number, a: Vec3, b: Vec3, c: Vec3): void {
    const p = this.positions;
    const i0 = this.indices[t * 3] * 3, i1 = this.indices[t * 3 + 1] * 3, i2 = this.indices[t * 3 + 2] * 3;
    a.set(p[i0], p[i0 + 1], p[i0 + 2]);
    b.set(p[i1], p[i1 + 1], p[i1 + 2]);
    c.set(p[i2], p[i2 + 1], p[i2 + 2]);
  }

  /** Appelle `fn(t)` une fois par triangle dont la cellule touche la boîte (coordonnées locales). */
  queryAabb(box: AABB, fn: (t: number) => void): void {
    const cs = this.cellSize;
    const x0 = Math.floor(box.minX / cs), x1 = Math.floor(box.maxX / cs);
    const y0 = Math.floor(box.minY / cs), y1 = Math.floor(box.maxY / cs);
    const z0 = Math.floor(box.minZ / cs), z1 = Math.floor(box.maxZ / cs);
    const id = this.nextStamp();
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          const list = this.grid.get(this.key(x, y, z));
          if (!list) continue;
          for (const t of list) {
            if (this.stamp[t] === id) continue;
            this.stamp[t] = id;
            fn(t);
          }
        }
  }

  private nextStamp(): number {
    this.stampId++;
    if (this.stampId >= 0xffffffff) {
      this.stamp.fill(0);
      this.stampId = 1;
    }
    return this.stampId;
  }

  private static ta = new Vec3();
  private static tb = new Vec3();
  private static tc = new Vec3();
  private static e1 = new Vec3();
  private static e2 = new Vec3();
  private static pv = new Vec3();

  /** Rayon (coordonnées locales). Renvoie la distance et remplit `normal`, ou -1. Parcours DDA de la grille. */
  raycast(o: XYZ, d: XYZ, maxDist: number, normal: Vec3): number {
    const cs = this.cellSize;
    let ix = Math.floor(o.x / cs), iy = Math.floor(o.y / cs), iz = Math.floor(o.z / cs);
    const stepX = d.x > 0 ? 1 : -1, stepY = d.y > 0 ? 1 : -1, stepZ = d.z > 0 ? 1 : -1;
    const tdx = d.x !== 0 ? Math.abs(cs / d.x) : Infinity;
    const tdy = d.y !== 0 ? Math.abs(cs / d.y) : Infinity;
    const tdz = d.z !== 0 ? Math.abs(cs / d.z) : Infinity;
    let tmx = d.x !== 0 ? ((d.x > 0 ? (ix + 1) * cs : ix * cs) - o.x) / d.x : Infinity;
    let tmy = d.y !== 0 ? ((d.y > 0 ? (iy + 1) * cs : iy * cs) - o.y) / d.y : Infinity;
    let tmz = d.z !== 0 ? ((d.z > 0 ? (iz + 1) * cs : iz * cs) - o.z) / d.z : Infinity;

    const id = this.nextStamp();
    let best = -1;
    const { ta, tb, tc } = TriMesh;
    let tCell = 0;
    const maxIter = 4096;
    for (let iter = 0; iter < maxIter && tCell <= maxDist; iter++) {
      const list = this.grid.get(this.key(ix, iy, iz));
      if (list) {
        for (const t of list) {
          if (this.stamp[t] === id) continue;
          this.stamp[t] = id;
          this.triangle(t, ta, tb, tc);
          const hit = rayTriangle(o, d, ta, tb, tc);
          if (hit >= 0 && hit <= maxDist && (best < 0 || hit < best)) {
            best = hit;
            TriMesh.e1.subVectors(tb, ta);
            TriMesh.e2.subVectors(tc, ta);
            normal.crossVectors(TriMesh.e1, TriMesh.e2).normalize();
            if (normal.dot(d) > 0) normal.scale(-1);
          }
        }
      }
      const next = Math.min(tmx, tmy, tmz);
      // Un impact trouvé avant la sortie de la cellule courante est forcément le plus proche.
      if (best >= 0 && best <= next) return best;
      tCell = next;
      if (tmx <= tmy && tmx <= tmz) { ix += stepX; tmx += tdx; }
      else if (tmy <= tmz) { iy += stepY; tmy += tdy; }
      else { iz += stepZ; tmz += tdz; }
    }
    return best;
  }

  /** Point du maillage le plus proche de `p` parmi les triangles proches (rayon `r`). */
  closestPoint(p: XYZ, r: number, out: Vec3): boolean {
    const box: AABB = { minX: p.x - r, minY: p.y - r, minZ: p.z - r, maxX: p.x + r, maxY: p.y + r, maxZ: p.z + r };
    let bestD = Infinity;
    const { ta, tb, tc, pv } = TriMesh;
    this.queryAabb(box, (t) => {
      this.triangle(t, ta, tb, tc);
      closestPointOnTriangle(p, ta, tb, tc, pv);
      const d = pv.distanceToSq(p);
      if (d < bestD) {
        bestD = d;
        out.copy(pv);
      }
    });
    return bestD <= r * r;
  }
}

/** Möller–Trumbore, double face. Renvoie la distance ou -1. */
export function rayTriangle(o: XYZ, d: XYZ, a: XYZ, b: XYZ, c: XYZ): number {
  const e1x = b.x - a.x, e1y = b.y - a.y, e1z = b.z - a.z;
  const e2x = c.x - a.x, e2y = c.y - a.y, e2z = c.z - a.z;
  const px = d.y * e2z - d.z * e2y, py = d.z * e2x - d.x * e2z, pz = d.x * e2y - d.y * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-10) return -1;
  const inv = 1 / det;
  const tx = o.x - a.x, ty = o.y - a.y, tz = o.z - a.z;
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < 0 || u > 1) return -1;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (d.x * qx + d.y * qy + d.z * qz) * inv;
  if (v < 0 || u + v > 1) return -1;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t >= 0 ? t : -1;
}
