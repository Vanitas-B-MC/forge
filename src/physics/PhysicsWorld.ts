import { EventBus } from '../core/EventBus';
import { Body, type BodyOptions } from './Body';
import { collide, createContact, type Contact } from './collide';
import { computeAabb, halfHeightOf, type Shape } from './shapes';
import { type AABB, type XYZ, Vec3, rayAabb } from './vec';

export interface RaycastHit {
  body: Body;
  point: Vec3;
  normal: Vec3;
  distance: number;
}

export interface QueryOptions {
  /** Couches testées (défaut : toutes). */
  mask?: number;
  /** Corps ignoré (souvent le tireur lui-même). */
  ignore?: Body | ((b: Body) => boolean);
  /** Inclure les zones trigger (défaut : false). */
  includeTriggers?: boolean;
}

export interface PhysicsEvents {
  /** Deux corps commencent à se toucher. `speed` = vitesse d'impact (pour le son). */
  contactBegin: { a: Body; b: Body; normal: Vec3; speed: number };
  contactEnd: { a: Body; b: Body };
  triggerEnter: { trigger: Body; other: Body };
  triggerExit: { trigger: Body; other: Body };
}

export interface PhysicsWorldOptions {
  gravity?: XYZ;
  /** Sous-pas par pas fixe : plus = plus stable/précis, plus coûteux. Défaut 2. */
  substeps?: number;
  /** Taille des cellules de la grille de recherche (≈ taille typique d'un objet × 2). Défaut 4. */
  cellSize?: number;
  /** Vitesse maximale des corps (anti-traversée). Défaut 80. */
  maxSpeed?: number;
}

const SLOP = 0.002;
const RESTITUTION_THRESHOLD = 1;
const SLEEP_SPEED_SQ = 0.02;
const SLEEP_TIME = 0.6;
const LARGE_CELL_COUNT = 64;

class SpatialHash {
  private map = new Map<number, Body[]>();
  readonly large: Body[] = [];

  constructor(readonly cellSize: number) {}

  private static key(x: number, y: number, z: number): number {
    return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) | 0;
  }

  cellsOf(b: AABB): number {
    const cs = this.cellSize;
    return (
      (Math.floor(b.maxX / cs) - Math.floor(b.minX / cs) + 1) *
      (Math.floor(b.maxY / cs) - Math.floor(b.minY / cs) + 1) *
      (Math.floor(b.maxZ / cs) - Math.floor(b.minZ / cs) + 1)
    );
  }

  insert(body: Body): void {
    const a = body.aabb;
    if (this.cellsOf(a) > LARGE_CELL_COUNT) {
      body._large = true;
      this.large.push(body);
      return;
    }
    body._large = false;
    const cs = this.cellSize;
    const x0 = Math.floor(a.minX / cs), x1 = Math.floor(a.maxX / cs);
    const y0 = Math.floor(a.minY / cs), y1 = Math.floor(a.maxY / cs);
    const z0 = Math.floor(a.minZ / cs), z1 = Math.floor(a.maxZ / cs);
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          const k = SpatialHash.key(x, y, z);
          let list = this.map.get(k);
          if (!list) this.map.set(k, (list = []));
          list.push(body);
          body._cells.push(k);
        }
  }

  remove(body: Body): void {
    if (body._large) {
      const i = this.large.indexOf(body);
      if (i >= 0) this.large.splice(i, 1);
      body._large = false;
      return;
    }
    for (const k of body._cells) {
      const list = this.map.get(k);
      if (!list) continue;
      const i = list.indexOf(body);
      if (i >= 0) {
        list[i] = list[list.length - 1];
        list.pop();
      }
      if (list.length === 0) this.map.delete(k);
    }
    body._cells.length = 0;
  }

  clear(): void {
    for (const list of this.map.values()) for (const b of list) b._cells.length = 0;
    this.map.clear();
    this.large.length = 0;
  }

  query(a: AABB, stamp: number, fn: (b: Body) => void): void {
    const cs = this.cellSize;
    const x0 = Math.floor(a.minX / cs), x1 = Math.floor(a.maxX / cs);
    const y0 = Math.floor(a.minY / cs), y1 = Math.floor(a.maxY / cs);
    const z0 = Math.floor(a.minZ / cs), z1 = Math.floor(a.maxZ / cs);
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++)
        for (let z = z0; z <= z1; z++) {
          const list = this.map.get(SpatialHash.key(x, y, z));
          if (!list) continue;
          for (const b of list) {
            if (stamps.get(b) === stamp) continue;
            stamps.set(b, stamp);
            fn(b);
          }
        }
    for (const b of this.large) {
      if (stamps.get(b) === stamp) continue;
      stamps.set(b, stamp);
      fn(b);
    }
  }
}

const stamps = new WeakMap<Body, number>();
let stampCounter = 0;

/**
 * Monde physique. Une instance par scène (créée automatiquement par `Scene`).
 *
 * ```ts
 * const ground = physics.add({ type: 'static', shape: Shapes.box(50, 0.5, 50) });
 * const ball = physics.add({ shape: Shapes.sphere(0.5), position: { x: 0, y: 10, z: 0 }, restitution: 0.6 });
 * const hit = physics.raycast(camera.position, forward, 100);
 * ```
 */
export class PhysicsWorld {
  readonly gravity: Vec3;
  readonly events = new EventBus<PhysicsEvents>();
  substeps: number;
  maxSpeed: number;
  private bodies: Body[] = [];
  private staticHash: SpatialHash;
  private movingHash: SpatialHash;
  private contact: Contact = createContact();
  private pairs = new Map<number, { a: Body; b: Body; trigger: boolean }>();
  private nextPairs = new Map<number, { a: Body; b: Body; trigger: boolean; normal?: Vec3; speed?: number }>();
  private candidates: Body[] = [];

  constructor(options: PhysicsWorldOptions = {}) {
    this.gravity = new Vec3().copy(options.gravity ?? { x: 0, y: -20, z: 0 });
    this.substeps = options.substeps ?? 2;
    this.maxSpeed = options.maxSpeed ?? 80;
    const cs = options.cellSize ?? 4;
    this.staticHash = new SpatialHash(cs);
    this.movingHash = new SpatialHash(cs);
  }

  get bodyCount(): number {
    return this.bodies.length;
  }

  get allBodies(): readonly Body[] {
    return this.bodies;
  }

  add(bodyOrOptions: Body | BodyOptions): Body {
    const body = bodyOrOptions instanceof Body ? bodyOrOptions : new Body(bodyOrOptions);
    if (body._world === this) return body;
    body._world = this;
    this.bodies.push(body);
    this.hashDirty = true;
    body.updateAabb();
    if (body.type === 'static') this.staticHash.insert(body);
    return body;
  }

  remove(body: Body): void {
    const i = this.bodies.indexOf(body);
    if (i < 0) return;
    this.bodies[i] = this.bodies[this.bodies.length - 1];
    this.bodies.pop();
    this.hashDirty = true;
    if (body.type === 'static') {
      this.staticHash.remove(body);
      this.wakeInAabb(body.aabb);
    }
    body._world = null;
    // Fin des contacts en cours avec ce corps.
    for (const [k, p] of this.pairs) {
      if (p.a === body || p.b === body) {
        this.pairs.delete(k);
        if (p.trigger) this.events.emit('triggerExit', p.a.isTrigger ? { trigger: p.a, other: p.b } : { trigger: p.b, other: p.a });
        else this.events.emit('contactEnd', { a: p.a, b: p.b });
      }
    }
  }

  /** @internal appelé par Body.teleport pour les corps statiques. */
  _moved(body: Body): void {
    if (body.type !== 'static' || body._world !== this) return;
    this.staticHash.remove(body);
    this.staticHash.insert(body);
  }

  clear(): void {
    for (const b of this.bodies) b._world = null;
    this.bodies = [];
    this.staticHash.clear();
    this.movingHash.clear();
    this.pairs.clear();
  }

  wakeInAabb(box: AABB): void {
    for (const b of this.bodies) {
      if (b.type === 'dynamic' && b.sleeping && b.aabb.maxX >= box.minX && b.aabb.minX <= box.maxX &&
        b.aabb.maxY >= box.minY - 0.1 && b.aabb.minY <= box.maxY + 0.1 && b.aabb.maxZ >= box.minZ && b.aabb.minZ <= box.maxZ) b.wake();
    }
  }

  // ---------------------------------------------------------------------------------------
  // Simulation
  // ---------------------------------------------------------------------------------------

  step(dt: number): void {
    const g = this.gravity;
    const bodies = this.bodies;

    for (const b of bodies) {
      if (b.type === 'static') continue;
      if (b.type === 'kinematic') {
        // Cinématique : soit piloté par sa vitesse, soit par moveKinematic() (qui gère previousPosition).
        if (b.velocity.lengthSq() > 0) {
          b.previousPosition.copy(b.position);
          b.position.addScaled(b.velocity, dt);
          b.updateAabb();
        }
        continue;
      }
      b.previousPosition.copy(b.position);
      if (b.sleeping) continue;
      b.onGround = false;
      b.velocity.x += (g.x * b.gravityScale + b.force.x * b.invMass) * dt;
      b.velocity.y += (g.y * b.gravityScale + b.force.y * b.invMass) * dt;
      b.velocity.z += (g.z * b.gravityScale + b.force.z * b.invMass) * dt;
      b.force.set(0, 0, 0);
      if (b.damping > 0) b.velocity.scale(1 / (1 + dt * b.damping));
      const s2 = b.velocity.lengthSq();
      if (s2 > this.maxSpeed * this.maxSpeed) b.velocity.scale(this.maxSpeed / Math.sqrt(s2));
    }

    this.nextPairs.clear();
    const h = dt / this.substeps;
    for (let s = 0; s < this.substeps; s++) {
      for (const b of bodies) {
        if (b.type !== 'dynamic' || b.sleeping) continue;
        b.position.addScaled(b.velocity, h);
        b.updateAabb();
      }
      this.rebuildMovingHash();
      for (const a of bodies) {
        if (a.type === 'static') continue;
        if (a.type === 'dynamic' && !a.sleeping) this.solveBody(a);
        else if (a.type === 'kinematic' || a.isTrigger) this.detectTriggers(a);
      }
    }

    this.updateSleep(dt);
    this.dispatchPairEvents();
    this.hashDirty = true;
  }

  /** À appeler si vous déplacez des corps à la main et faites des requêtes avant le prochain step(). */
  markDirty(): void {
    this.hashDirty = true;
  }

  private rebuildMovingHash(): void {
    this.movingHash.clear();
    for (const b of this.bodies) if (b.type !== 'static') this.movingHash.insert(b);
  }

  private gatherCandidates(box: AABB): Body[] {
    const out = this.candidates;
    out.length = 0;
    const stamp = ++stampCounter;
    const push = (b: Body) => out.push(b);
    this.staticHash.query(box, stamp, push);
    this.movingHash.query(box, stamp, push);
    return out;
  }

  private pairKey(a: Body, b: Body): number {
    return a.id < b.id ? a.id * 4194304 + b.id : b.id * 4194304 + a.id;
  }

  private solveBody(a: Body): void {
    const candidates = this.gatherCandidates(a.aabb);
    for (let i = 0; i < candidates.length; i++) {
      const b = candidates[i];
      if (b === a || !a.canCollideWith(b)) continue;
      // Paire dynamique/dynamique éveillée : traitée une seule fois (par le plus petit id).
      if (b.type === 'dynamic' && !b.sleeping && !b.isTrigger && !a.isTrigger && b.id < a.id) continue;
      if (!collide(a.shape, a.position, b.shape, b.position, this.contact)) continue;

      if (a.isTrigger || b.isTrigger) {
        this.nextPairs.set(this.pairKey(a, b), { a, b, trigger: true });
        continue;
      }
      this.resolve(a, b, this.contact);
    }
  }

  private detectTriggers(a: Body): void {
    const candidates = this.gatherCandidates(a.aabb);
    for (const b of candidates) {
      if (b === a || !a.canCollideWith(b)) continue;
      if (!a.isTrigger && !b.isTrigger) continue;
      if (a.isTrigger && b.isTrigger) continue;
      if (collide(a.shape, a.position, b.shape, b.position, this.contact)) {
        this.nextPairs.set(this.pairKey(a, b), { a, b, trigger: true });
      }
    }
  }

  private resolve(a: Body, b: Body, c: Contact): void {
    const n = c.normal;
    const imA = a.invMass;
    let imB = b.type === 'dynamic' ? b.invMass : 0;
    if (b.type === 'dynamic' && b.sleeping) {
      if (a.velocity.lengthSq() > 0.25 || c.depth > 0.05) b.wake();
      else imB = 0; // Corps endormi : traité comme un appui fixe.
    }
    const total = imA + imB;
    if (total === 0) return;

    // 1. Correction de position (sépare les corps).
    const corr = Math.max(c.depth - SLOP, 0) / total;
    a.position.addScaled(n, corr * imA);
    if (imB > 0) b.position.addScaled(n, -corr * imB);

    // 2. Impulsion de vitesse (rebond + frottement).
    const rvx = a.velocity.x - b.velocity.x;
    const rvy = a.velocity.y - b.velocity.y;
    const rvz = a.velocity.z - b.velocity.z;
    const vn = rvx * n.x + rvy * n.y + rvz * n.z;
    if (vn < 0) {
      const e = -vn > RESTITUTION_THRESHOLD ? Math.max(a.restitution, b.restitution) : 0;
      const j = (-(1 + e) * vn) / total;
      a.velocity.addScaled(n, j * imA);
      if (imB > 0) b.velocity.addScaled(n, -j * imB);

      const tx = rvx - n.x * vn, ty = rvy - n.y * vn, tz = rvz - n.z * vn;
      const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
      if (tl > 1e-6) {
        const mu = Math.sqrt(a.friction * b.friction);
        const jt = Math.min(tl / total, mu * j);
        const k = jt / tl;
        a.velocity.x -= tx * k * imA; a.velocity.y -= ty * k * imA; a.velocity.z -= tz * k * imA;
        if (imB > 0) { b.velocity.x += tx * k * imB; b.velocity.y += ty * k * imB; b.velocity.z += tz * k * imB; }
      }
    }

    a.updateAabb();
    if (imB > 0) b.updateAabb();
    if (n.y > 0.7) {
      a.onGround = true;
      a.groundNormal.copy(n);
    } else if (n.y < -0.7 && b.type === 'dynamic') {
      b.onGround = true;
      b.groundNormal.set(-n.x, -n.y, -n.z);
    }

    const key = this.pairKey(a, b);
    if (!this.nextPairs.has(key)) this.nextPairs.set(key, { a, b, trigger: false, normal: n.clone(), speed: Math.max(0, -vn) });
  }

  private updateSleep(dt: number): void {
    for (const b of this.bodies) {
      if (b.type !== 'dynamic' || b.sleeping || !b.canSleep) continue;
      if (b.onGround && b.velocity.lengthSq() < SLEEP_SPEED_SQ) {
        b.sleepTimer += dt;
        if (b.sleepTimer > SLEEP_TIME) {
          b.sleeping = true;
          b.velocity.set(0, 0, 0);
        }
      } else b.sleepTimer = 0;
    }
  }

  private dispatchPairEvents(): void {
    // Les corps endormis gardent leurs contacts (pas de faux « contactEnd »).
    for (const [k, p] of this.pairs) {
      if (this.nextPairs.has(k)) continue;
      if (!p.trigger && ((p.a.sleeping || p.a.type !== 'dynamic') && (p.b.sleeping || p.b.type !== 'dynamic'))) {
        this.nextPairs.set(k, p);
        continue;
      }
      if (p.trigger) this.events.emit('triggerExit', p.a.isTrigger ? { trigger: p.a, other: p.b } : { trigger: p.b, other: p.a });
      else this.events.emit('contactEnd', { a: p.a, b: p.b });
    }
    for (const [k, p] of this.nextPairs) {
      if (this.pairs.has(k)) continue;
      if (p.trigger) this.events.emit('triggerEnter', p.a.isTrigger ? { trigger: p.a, other: p.b } : { trigger: p.b, other: p.a });
      else this.events.emit('contactBegin', { a: p.a, b: p.b, normal: p.normal ?? new Vec3(0, 1, 0), speed: p.speed ?? 0 });
    }
    const old = this.pairs;
    this.pairs = this.nextPairs as typeof this.pairs;
    this.nextPairs = old as typeof this.nextPairs;
    this.nextPairs.clear();
  }

  // ---------------------------------------------------------------------------------------
  // Requêtes
  // ---------------------------------------------------------------------------------------

  private accept(b: Body, o: QueryOptions): boolean {
    if (o.mask !== undefined && (o.mask & b.layer) === 0) return false;
    if (b.isTrigger && !o.includeTriggers) return false;
    if (o.ignore) {
      if (typeof o.ignore === 'function' ? o.ignore(b) : o.ignore === b) return false;
    }
    return true;
  }

  /**
   * Appelle `fn` pour chaque corps qui chevauche la forme placée en `position`.
   * Sert au contrôleur de personnage, aux explosions, à l'IA...
   */
  contacts(shape: Shape, position: XYZ, options: QueryOptions, fn: (body: Body, contact: Contact) => void): void {
    const box = computeAabb(shape, position, { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 });
    this.rebuildMovingHashIfNeeded();
    const candidates = [...this.gatherCandidates(box)];
    const c = createContact();
    for (const b of candidates) {
      if (!this.accept(b, options)) continue;
      if (collide(shape, position, b.shape, b.position, c)) fn(b, c);
    }
  }

  /** Corps qui chevauchent une forme. */
  overlap(shape: Shape, position: XYZ, options: QueryOptions = {}): Body[] {
    const out: Body[] = [];
    this.contacts(shape, position, options, (b) => out.push(b));
    return out;
  }

  /** Corps dans une sphère (explosions, détection d'ennemis). */
  overlapSphere(center: XYZ, radius: number, options: QueryOptions = {}): Body[] {
    return this.overlap({ type: 'sphere', radius }, center, options);
  }

  private hashDirty = true;
  private rebuildMovingHashIfNeeded(): void {
    // Les requêtes hors step() voient les positions courantes des corps mobiles.
    if (!this.hashDirty) return;
    for (const b of this.bodies) if (b.type !== 'static') b.updateAabb();
    this.rebuildMovingHash();
    this.hashDirty = false;
  }

  /** Lancer de rayon. `direction` n'a pas besoin d'être normalisée. */
  raycast(origin: XYZ, direction: XYZ, maxDistance = 1000, options: QueryOptions = {}): RaycastHit | null {
    const len = Math.hypot(direction.x, direction.y, direction.z);
    if (len < 1e-9) return null;
    const d = { x: direction.x / len, y: direction.y / len, z: direction.z / len };
    const inv = { x: 1 / d.x, y: 1 / d.y, z: 1 / d.z };
    const end = { x: origin.x + d.x * maxDistance, y: origin.y + d.y * maxDistance, z: origin.z + d.z * maxDistance };
    const box: AABB = {
      minX: Math.min(origin.x, end.x), maxX: Math.max(origin.x, end.x),
      minY: Math.min(origin.y, end.y), maxY: Math.max(origin.y, end.y),
      minZ: Math.min(origin.z, end.z), maxZ: Math.max(origin.z, end.z),
    };

    let candidates: readonly Body[];
    if (this.staticHash.cellsOf(box) > 4096) {
      for (const b of this.bodies) if (b.type !== 'static') b.updateAabb();
      candidates = this.bodies;
    } else {
      this.rebuildMovingHashIfNeeded();
      candidates = [...this.gatherCandidates(box)];
    }

    let best: RaycastHit | null = null;
    let bestT = maxDistance;
    const normal = new Vec3();
    for (const b of candidates) {
      if (!this.accept(b, options)) continue;
      if (rayAabb(origin, inv, b.aabb, bestT) < 0) continue;
      const t = rayShape(origin, d, inv, b.shape, b.position, bestT, normal);
      if (t >= 0 && t <= bestT) {
        bestT = t;
        best = {
          body: b,
          distance: t,
          normal: normal.clone(),
          point: new Vec3(origin.x + d.x * t, origin.y + d.y * t, origin.z + d.z * t),
        };
      }
    }
    return best;
  }
}

// -------------------------------------------------------------------------------------------
// Rayon contre formes
// -------------------------------------------------------------------------------------------

const rv = new Vec3();

function rayShape(o: XYZ, d: XYZ, inv: XYZ, shape: Shape, p: XYZ, maxDist: number, normal: Vec3): number {
  switch (shape.type) {
    case 'sphere':
    case 'capsule':
      return rayCapsule(o, d, p, halfHeightOf(shape), shape.radius, normal);
    case 'box': {
      const e = shape.halfExtents;
      const box = { minX: p.x - e.x, maxX: p.x + e.x, minY: p.y - e.y, maxY: p.y + e.y, minZ: p.z - e.z, maxZ: p.z + e.z };
      const t = rayAabb(o, inv, box, maxDist);
      if (t < 0) return -1;
      // Normale : face la plus proche du point d'impact.
      const hx = (o.x + d.x * t - p.x) / e.x, hy = (o.y + d.y * t - p.y) / e.y, hz = (o.z + d.z * t - p.z) / e.z;
      const ax = Math.abs(hx), ay = Math.abs(hy), az = Math.abs(hz);
      if (ax >= ay && ax >= az) normal.set(Math.sign(hx), 0, 0);
      else if (ay >= az) normal.set(0, Math.sign(hy), 0);
      else normal.set(0, 0, Math.sign(hz));
      return t;
    }
    case 'heightfield': {
      const f = shape.field;
      const step = f.cellSize * 0.5;
      let prevT = 0;
      let prevAbove = true;
      for (let t = 0; t <= maxDist; t += step) {
        const x = o.x + d.x * t - p.x, y = o.y + d.y * t - p.y, z = o.z + d.z * t - p.z;
        const h = f.sample(x, z);
        if (Number.isNaN(h)) { prevAbove = true; prevT = t; continue; }
        const above = y >= h;
        if (!above && prevAbove && t > 0) {
          // Affinage par dichotomie entre prevT et t.
          let lo = prevT, hi = t;
          for (let i = 0; i < 12; i++) {
            const mid = (lo + hi) / 2;
            const mx = o.x + d.x * mid - p.x, my = o.y + d.y * mid - p.y, mz = o.z + d.z * mid - p.z;
            const mh = f.sample(mx, mz);
            if (Number.isNaN(mh) || my >= mh) lo = mid;
            else hi = mid;
          }
          f.sample(o.x + d.x * hi - p.x, o.z + d.z * hi - p.z, normal);
          return hi;
        }
        if (!above && t === 0) return -1; // origine sous le terrain
        prevAbove = above;
        prevT = t;
      }
      return -1;
    }
    case 'trimesh': {
      const local = { x: o.x - p.x, y: o.y - p.y, z: o.z - p.z };
      const t0 = rayAabb(local, inv, shape.mesh.bounds, maxDist);
      if (t0 < 0) return -1;
      const start = { x: local.x + d.x * t0, y: local.y + d.y * t0, z: local.z + d.z * t0 };
      const t = shape.mesh.raycast(start, d, maxDist - t0, normal);
      return t < 0 ? -1 : t + t0;
    }
  }
}

/** Rayon / capsule verticale (Inigo Quilez). Sphère si halfHeight = 0. */
function rayCapsule(o: XYZ, d: XYZ, c: XYZ, hh: number, r: number, normal: Vec3): number {
  const pa = { x: c.x, y: c.y - hh, z: c.z };
  const pb = { x: c.x, y: c.y + hh, z: c.z };
  let t = -1;
  if (hh < 1e-6) {
    t = raySphere(o, d, c, r);
  } else {
    const bay = pb.y - pa.y; // ba = (0, bay, 0)
    const oax = o.x - pa.x, oay = o.y - pa.y, oaz = o.z - pa.z;
    const baba = bay * bay;
    const bard = bay * d.y;
    const baoa = bay * oay;
    const rdoa = d.x * oax + d.y * oay + d.z * oaz;
    const oaoa = oax * oax + oay * oay + oaz * oaz;
    const a = baba - bard * bard;
    const b = baba * rdoa - baoa * bard;
    const cc = baba * oaoa - baoa * baoa - r * r * baba;
    const h = b * b - a * cc;
    if (Math.abs(a) > 1e-9 && h >= 0) {
      const tb = (-b - Math.sqrt(h)) / a;
      const y = baoa + tb * bard;
      if (y > 0 && y < baba && tb >= 0) t = tb;
    }
    if (t < 0) {
      const t1 = raySphere(o, d, pa, r);
      const t2 = raySphere(o, d, pb, r);
      t = t1 < 0 ? t2 : t2 < 0 ? t1 : Math.min(t1, t2);
    }
  }
  if (t < 0) return -1;
  const hx = o.x + d.x * t, hy = o.y + d.y * t, hz = o.z + d.z * t;
  const sy = Math.min(Math.max(hy, pa.y), pb.y);
  normal.set(hx - c.x, hy - sy, hz - c.z).normalize();
  return t;
}

function raySphere(o: XYZ, d: XYZ, c: XYZ, r: number): number {
  rv.set(o.x - c.x, o.y - c.y, o.z - c.z);
  const b = rv.dot(d);
  const cc = rv.lengthSq() - r * r;
  if (cc > 0 && b > 0) return -1;
  const disc = b * b - cc;
  if (disc < 0) return -1;
  const t = -b - Math.sqrt(disc);
  return t < 0 ? 0 : t; // origine dans la sphère → impact immédiat
}
