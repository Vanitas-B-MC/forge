/**
 * Grille de navigation 2D (plan XZ) + recherche de chemin A*.
 * Pour l'IA : ennemis qui contournent les murs, PNJ qui se déplacent, unités d'un jeu de stratégie.
 *
 * ```ts
 * const nav = new NavGrid({ minX: -150, minZ: -150, width: 300, depth: 300, cellSize: 2 });
 * nav.build((x, z) => terrainSlope(x, z) < 0.6 && !isWall(x, z));
 * // ou à partir de la physique :
 * nav.buildFromPhysics(physics, { radius: 0.5, height: 1.8, groundY: (x, z) => terrain.heightAt(x, z) });
 * const path = nav.findPath(enemy.position, player.position); // [{x, z}, ...] ou null
 * ```
 *
 * Chemins lissés (« string pulling ») : l'IA va en ligne droite dès qu'elle le peut.
 */
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { Shapes } from '../physics/shapes';
import type { Body } from '../physics/Body';

export interface NavGridOptions {
  minX: number;
  minZ: number;
  width: number;
  depth: number;
  cellSize: number;
}

export interface NavPoint {
  x: number;
  z: number;
}

const SQRT2 = Math.SQRT2;
const DIRS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, SQRT2], [1, -1, SQRT2], [-1, 1, SQRT2], [-1, -1, SQRT2],
] as const;

export class NavGrid {
  readonly cols: number;
  readonly rows: number;
  readonly cellSize: number;
  readonly minX: number;
  readonly minZ: number;
  /** 1 = praticable. */
  readonly walkable: Uint8Array;

  private g: Float32Array;
  private parent: Int32Array;
  private stamp: Uint32Array;
  private closed: Uint32Array;
  private search = 0;
  private heap: Int32Array;
  private heapF: Float32Array;
  private heapSize = 0;

  constructor(o: NavGridOptions) {
    this.cellSize = o.cellSize;
    this.minX = o.minX;
    this.minZ = o.minZ;
    this.cols = Math.max(1, Math.ceil(o.width / o.cellSize));
    this.rows = Math.max(1, Math.ceil(o.depth / o.cellSize));
    const n = this.cols * this.rows;
    this.walkable = new Uint8Array(n).fill(1);
    this.g = new Float32Array(n);
    this.parent = new Int32Array(n);
    this.stamp = new Uint32Array(n);
    this.closed = new Uint32Array(n);
    this.heap = new Int32Array(n * 2);
    this.heapF = new Float32Array(n * 2);
  }

  // ----- Coordonnées -----

  col(x: number): number {
    return Math.floor((x - this.minX) / this.cellSize);
  }

  row(z: number): number {
    return Math.floor((z - this.minZ) / this.cellSize);
  }

  inside(c: number, r: number): boolean {
    return c >= 0 && r >= 0 && c < this.cols && r < this.rows;
  }

  /** Centre de la cellule, en coordonnées monde. */
  center(c: number, r: number): NavPoint {
    return { x: this.minX + (c + 0.5) * this.cellSize, z: this.minZ + (r + 0.5) * this.cellSize };
  }

  isWalkableCell(c: number, r: number): boolean {
    return this.inside(c, r) && this.walkable[r * this.cols + c] === 1;
  }

  isWalkable(x: number, z: number): boolean {
    return this.isWalkableCell(this.col(x), this.row(z));
  }

  setWalkable(c: number, r: number, value: boolean): void {
    if (this.inside(c, r)) this.walkable[r * this.cols + c] = value ? 1 : 0;
  }

  /** Bloque / débloque une zone rectangulaire (porte qui s'ouvre, bâtiment construit...). */
  setArea(minX: number, minZ: number, maxX: number, maxZ: number, value: boolean): void {
    for (let r = this.row(minZ); r <= this.row(maxZ); r++)
      for (let c = this.col(minX); c <= this.col(maxX); c++) this.setWalkable(c, r, value);
  }

  // ----- Construction -----

  build(isWalkable: (x: number, z: number) => boolean): this {
    for (let r = 0; r < this.rows; r++)
      for (let c = 0; c < this.cols; c++) {
        const p = this.center(c, r);
        this.walkable[r * this.cols + c] = isWalkable(p.x, p.z) ? 1 : 0;
      }
    return this;
  }

  /**
   * Marque comme bloquées les cellules où une capsule de la taille de l'agent toucherait un obstacle statique.
   * `groundY` donne la hauteur du sol ; `maxSlope` (degrés) exclut les pentes trop raides si `slopeAt` est fourni.
   */
  buildFromPhysics(
    physics: PhysicsWorld,
    o: {
      radius: number;
      height: number;
      groundY: (x: number, z: number) => number;
      mask?: number;
      ignore?: (b: Body) => boolean;
      slopeAt?: (x: number, z: number) => number;
      maxSlope?: number;
    },
  ): this {
    const shape = Shapes.capsule(o.radius, o.height);
    const maxSlopeTan = Math.tan(((o.maxSlope ?? 45) * Math.PI) / 180);
    const ignore = (b: Body) => b.type !== 'static' || b.shape.type === 'heightfield' || (o.ignore?.(b) ?? false);
    return this.build((x, z) => {
      const y = o.groundY(x, z);
      if (Number.isNaN(y)) return false;
      if (o.slopeAt && o.slopeAt(x, z) > maxSlopeTan) return false;
      // Capsule légèrement surélevée : elle ne touche que les obstacles, pas le sol.
      const pos = { x, y: y + o.height / 2 + 0.15, z };
      return physics.overlap(shape, pos, { mask: o.mask, ignore }).length === 0;
    });
  }

  // ----- Recherche -----

  /** Cellule praticable la plus proche (recherche en anneaux). */
  nearestWalkable(c: number, r: number, maxRadius = 6): [number, number] | null {
    if (this.isWalkableCell(c, r)) return [c, r];
    for (let d = 1; d <= maxRadius; d++) {
      let best: [number, number] | null = null;
      let bestD = Infinity;
      for (let dr = -d; dr <= d; dr++)
        for (let dc = -d; dc <= d; dc++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== d) continue;
          if (!this.isWalkableCell(c + dc, r + dr)) continue;
          const dist = dc * dc + dr * dr;
          if (dist < bestD) {
            bestD = dist;
            best = [c + dc, r + dr];
          }
        }
      if (best) return best;
    }
    return null;
  }

  /** Ligne droite praticable entre deux points (parcours de toutes les cellules traversées). */
  hasLineOfSight(a: NavPoint, b: NavPoint): boolean {
    const cs = this.cellSize;
    let c = this.col(a.x), r = this.row(a.z);
    const ec = this.col(b.x), er = this.row(b.z);
    const dx = b.x - a.x, dz = b.z - a.z;
    const stepC = dx > 0 ? 1 : -1, stepR = dz > 0 ? 1 : -1;
    const tdx = dx !== 0 ? Math.abs(cs / dx) : Infinity;
    const tdz = dz !== 0 ? Math.abs(cs / dz) : Infinity;
    let tmx = dx !== 0 ? ((dx > 0 ? this.minX + (c + 1) * cs : this.minX + c * cs) - a.x) / dx : Infinity;
    let tmz = dz !== 0 ? ((dz > 0 ? this.minZ + (r + 1) * cs : this.minZ + r * cs) - a.z) / dz : Infinity;
    for (let i = 0; i < this.cols + this.rows + 2; i++) {
      if (!this.isWalkableCell(c, r)) return false;
      if (c === ec && r === er) return true;
      if (Math.abs(tmx - tmz) < 1e-9) {
        // Passage exact par un coin : les deux voisines doivent être libres.
        if (!this.isWalkableCell(c + stepC, r) || !this.isWalkableCell(c, r + stepR)) return false;
        c += stepC; r += stepR; tmx += tdx; tmz += tdz;
      } else if (tmx < tmz) { c += stepC; tmx += tdx; }
      else { r += stepR; tmz += tdz; }
    }
    return false;
  }

  /**
   * Chemin A* (8 directions, sans couper les coins), lissé.
   * Renvoie la liste des points à suivre (sans le départ, avec l'arrivée exacte), ou null si impossible.
   */
  findPath(from: NavPoint, to: NavPoint, maxIterations = this.cols * this.rows * 2): NavPoint[] | null {
    const start = this.nearestWalkable(this.col(from.x), this.row(from.z));
    const goal = this.nearestWalkable(this.col(to.x), this.row(to.z));
    if (!start || !goal) return null;
    const cols = this.cols;
    const s = start[1] * cols + start[0];
    const gIdx = goal[1] * cols + goal[0];
    const goalExact = this.isWalkable(to.x, to.z) ? to : this.center(goal[0], goal[1]);
    if (s === gIdx) return [goalExact];
    if (this.hasLineOfSight(from, goalExact) && this.isWalkable(from.x, from.z)) return [goalExact];

    const id = ++this.search;
    const g = this.g, parent = this.parent, stamp = this.stamp, closed = this.closed;
    const gc = goal[0], gr = goal[1];
    const h = (i: number) => {
      const dc = Math.abs((i % cols) - gc), dr = Math.abs(Math.floor(i / cols) - gr);
      return (dc + dr) + (SQRT2 - 2) * Math.min(dc, dr); // distance octile
    };
    this.heapSize = 0;
    g[s] = 0;
    parent[s] = -1;
    stamp[s] = id;
    this.push(s, h(s));

    let found = false;
    let iter = 0;
    while (this.heapSize > 0 && iter++ < maxIterations) {
      const cur = this.pop();
      if (closed[cur] === id) continue;
      closed[cur] = id;
      if (cur === gIdx) {
        found = true;
        break;
      }
      const cc = cur % cols, cr = (cur - cc) / cols;
      for (const [dc, dr, cost] of DIRS) {
        const nc = cc + dc, nr = cr + dr;
        if (!this.isWalkableCell(nc, nr)) continue;
        // Pas de diagonale qui rase un coin bloqué.
        if (dc !== 0 && dr !== 0 && (!this.isWalkableCell(cc + dc, cr) || !this.isWalkableCell(cc, cr + dr))) continue;
        const n = nr * cols + nc;
        if (closed[n] === id) continue;
        const ng = g[cur] + cost;
        if (stamp[n] !== id || ng < g[n]) {
          stamp[n] = id;
          g[n] = ng;
          parent[n] = cur;
          this.push(n, ng + h(n));
        }
      }
    }
    if (!found) return null;

    const cells: NavPoint[] = [];
    for (let i = gIdx; i !== -1 && i !== s; i = parent[i]) cells.push(this.center(i % cols, Math.floor(i / cols)));
    cells.reverse();
    cells[cells.length - 1] = goalExact;
    return this.smooth(from, cells);
  }

  private smooth(from: NavPoint, pts: NavPoint[]): NavPoint[] {
    const out: NavPoint[] = [];
    let anchor = from;
    let i = 0;
    while (i < pts.length) {
      let j = pts.length - 1;
      while (j > i && !this.hasLineOfSight(anchor, pts[j])) j--;
      out.push(pts[j]);
      anchor = pts[j];
      i = j + 1;
    }
    return out;
  }

  // ----- Tas binaire (min) -----

  private push(i: number, f: number): void {
    let k = this.heapSize++;
    if (k >= this.heap.length) {
      // Agrandissement rare (beaucoup de doublons dans le tas).
      const h2 = new Int32Array(this.heap.length * 2); h2.set(this.heap); this.heap = h2;
      const f2 = new Float32Array(this.heapF.length * 2); f2.set(this.heapF); this.heapF = f2;
    }
    while (k > 0) {
      const p = (k - 1) >> 1;
      if (this.heapF[p] <= f) break;
      this.heap[k] = this.heap[p];
      this.heapF[k] = this.heapF[p];
      k = p;
    }
    this.heap[k] = i;
    this.heapF[k] = f;
  }

  private pop(): number {
    const top = this.heap[0];
    const n = --this.heapSize;
    const li = this.heap[n], lf = this.heapF[n];
    let k = 0;
    while (true) {
      let c = 2 * k + 1;
      if (c >= n) break;
      if (c + 1 < n && this.heapF[c + 1] < this.heapF[c]) c++;
      if (this.heapF[c] >= lf) break;
      this.heap[k] = this.heap[c];
      this.heapF[k] = this.heapF[c];
      k = c;
    }
    this.heap[k] = li;
    this.heapF[k] = lf;
    return top;
  }
}
