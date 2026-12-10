import {
  Color,
  DynamicDrawUsage,
  Euler,
  InstancedMesh,
  LOD,
  Matrix4,
  Quaternion,
  Vector3,
  type BufferGeometry,
  type Material,
  type Object3D,
} from 'three';

const _m = new Matrix4();
const _p = new Vector3();
const _q = new Quaternion();
const _s = new Vector3();
const _e = new Euler();

export interface InstanceTransform {
  position: { x: number; y: number; z: number };
  /** Rotation en radians (Euler XYZ) ou quaternion. */
  rotation?: { x: number; y: number; z: number } | Quaternion;
  scale?: number | { x: number; y: number; z: number };
}

/**
 * Des milliers de copies d'un même objet en UN seul appel de dessin (arbres, herbe, rochers, balles...).
 * Chaque instance a un identifiant stable, même après des suppressions.
 *
 * ```ts
 * const trees = new InstancedGroup(treeGeo, treeMat, 5000, { castShadow: true });
 * scene.add(trees.mesh);
 * const id = trees.add({ position: { x: 3, y: 0, z: 8 }, rotation: { x: 0, y: 1.2, z: 0 }, scale: 1.4 });
 * trees.remove(id);
 * ```
 */
export class InstancedGroup {
  readonly mesh: InstancedMesh;
  readonly capacity: number;
  private idToSlot = new Map<number, number>();
  private slotToId: number[] = [];
  private nextId = 1;
  private dirty = false;
  private boundsDirty = false;

  constructor(geometry: BufferGeometry, material: Material | Material[], capacity: number, options: { castShadow?: boolean; receiveShadow?: boolean; dynamic?: boolean } = {}) {
    this.capacity = capacity;
    this.mesh = new InstancedMesh(geometry, material, capacity);
    this.mesh.count = 0;
    this.mesh.castShadow = options.castShadow ?? false;
    this.mesh.receiveShadow = options.receiveShadow ?? true;
    if (options.dynamic) this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    // Le moteur appelle flush() automatiquement juste avant chaque rendu.
    InstancedGroup.live.add(this);
  }

  /** @internal groupes vivants, mis à jour par l'Engine avant le rendu. */
  static readonly live = new Set<InstancedGroup>();

  /** @internal */
  static flushAll(): void {
    for (const g of InstancedGroup.live) g.flush();
  }

  get count(): number {
    return this.mesh.count;
  }

  private compose(t: InstanceTransform): Matrix4 {
    _p.set(t.position.x, t.position.y, t.position.z);
    if (!t.rotation) _q.identity();
    else if ((t.rotation as Quaternion).isQuaternion) _q.copy(t.rotation as Quaternion);
    else {
      const r = t.rotation as { x: number; y: number; z: number };
      _q.setFromEuler(_e.set(r.x, r.y, r.z));
    }
    if (t.scale === undefined) _s.set(1, 1, 1);
    else if (typeof t.scale === 'number') _s.setScalar(t.scale);
    else _s.set(t.scale.x, t.scale.y, t.scale.z);
    return _m.compose(_p, _q, _s);
  }

  /** Ajoute une instance. Renvoie son identifiant, ou -1 si la capacité est atteinte. */
  add(t: InstanceTransform, color?: Color | number | string): number {
    if (this.mesh.count >= this.capacity) return -1;
    const slot = this.mesh.count++;
    const id = this.nextId++;
    this.idToSlot.set(id, slot);
    this.slotToId[slot] = id;
    this.mesh.setMatrixAt(slot, this.compose(t));
    if (color !== undefined) this.mesh.setColorAt(slot, color instanceof Color ? color : new Color(color));
    this.dirty = this.boundsDirty = true;
    return id;
  }

  set(id: number, t: InstanceTransform): void {
    const slot = this.idToSlot.get(id);
    if (slot === undefined) return;
    this.mesh.setMatrixAt(slot, this.compose(t));
    this.dirty = this.boundsDirty = true;
  }

  /** Écrit directement une matrice (le plus rapide pour des milliers d'objets mobiles). */
  setMatrix(id: number, matrix: Matrix4): void {
    const slot = this.idToSlot.get(id);
    if (slot === undefined) return;
    this.mesh.setMatrixAt(slot, matrix);
    this.dirty = this.boundsDirty = true;
  }

  setColor(id: number, color: Color | number | string): void {
    const slot = this.idToSlot.get(id);
    if (slot === undefined) return;
    this.mesh.setColorAt(slot, color instanceof Color ? color : new Color(color));
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  getPosition(id: number, out = new Vector3()): Vector3 {
    const slot = this.idToSlot.get(id);
    if (slot === undefined) return out;
    this.mesh.getMatrixAt(slot, _m);
    return out.setFromMatrixPosition(_m);
  }

  has(id: number): boolean {
    return this.idToSlot.has(id);
  }

  remove(id: number): void {
    const slot = this.idToSlot.get(id);
    if (slot === undefined) return;
    const last = this.mesh.count - 1;
    if (slot !== last) {
      // La dernière instance prend la place libérée.
      this.mesh.getMatrixAt(last, _m);
      this.mesh.setMatrixAt(slot, _m);
      if (this.mesh.instanceColor) {
        const c = new Color();
        this.mesh.getColorAt(last, c);
        this.mesh.setColorAt(slot, c);
      }
      const movedId = this.slotToId[last];
      this.slotToId[slot] = movedId;
      this.idToSlot.set(movedId, slot);
    }
    this.slotToId.length = last;
    this.idToSlot.delete(id);
    this.mesh.count = last;
    this.dirty = this.boundsDirty = true;
  }

  clear(): void {
    this.idToSlot.clear();
    this.slotToId.length = 0;
    this.mesh.count = 0;
    this.dirty = this.boundsDirty = true;
  }

  /** Envoie les modifications au GPU et recalcule les bornes (culling correct). */
  flush(): void {
    if (this.dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
      this.dirty = false;
    }
    if (this.boundsDirty) {
      this.mesh.computeBoundingSphere();
      this.boundsDirty = false;
    }
  }

  dispose(): void {
    InstancedGroup.live.delete(this);
    this.mesh.removeFromParent();
    this.mesh.dispose();
  }
}

/**
 * Niveaux de détail : affiche une version plus simple d'un objet quand il est loin.
 *
 * ```ts
 * const tree = createLOD([
 *   { object: treeHigh, distance: 0 },
 *   { object: treeLow, distance: 40 },
 *   { object: treeBillboard, distance: 120 },
 * ]);
 * ```
 */
export function createLOD(levels: { object: Object3D; distance: number }[], hysteresis = 0.1): LOD {
  const lod = new LOD();
  for (const l of levels) lod.addLevel(l.object, l.distance, hysteresis);
  return lod;
}
