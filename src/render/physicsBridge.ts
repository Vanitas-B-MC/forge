import {
  Box3,
  BufferAttribute,
  BufferGeometry,
  LineBasicMaterial,
  LineSegments,
  Mesh,
  Vector3,
  type Object3D,
} from 'three';
import { Body } from '../physics/Body';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import { Shapes, TriMesh, halfHeightOf, type BoxShape } from '../physics/shapes';

/**
 * Passerelles entre les objets Three.js et la physique.
 */

/** Fusionne tous les maillages d'un objet (en coordonnées monde) en un TriMesh statique. */
export function trimeshFromObject(root: Object3D, filter?: (mesh: Mesh) => boolean): TriMesh {
  root.updateWorldMatrix(true, true);
  const positions: number[] = [];
  const indices: number[] = [];
  const v = new Vector3();
  root.traverse((o: Object3D) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh || mesh.userData.forgeOutline) return;
    if (filter && !filter(mesh)) return;
    const geo = mesh.geometry as BufferGeometry;
    const pos = geo.getAttribute('position');
    if (!pos) return;
    const base = positions.length / 3;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      positions.push(v.x, v.y, v.z);
    }
    const index = geo.getIndex();
    if (index) for (let i = 0; i < index.count; i++) indices.push(base + index.getX(i));
    else for (let i = 0; i < pos.count; i++) indices.push(base + i);
  });
  return new TriMesh(new Float32Array(positions), new Uint32Array(indices));
}

/** Boîte englobante (monde) d'un objet → forme + centre, pour un collider simple. */
export function boxFromObject(root: Object3D): { shape: BoxShape; center: Vector3 } {
  root.updateWorldMatrix(true, true);
  const box = new Box3().setFromObject(root);
  const size = box.getSize(new Vector3());
  const center = box.getCenter(new Vector3());
  return { shape: Shapes.box(size.x / 2, size.y / 2, size.z / 2), center };
}

/** Ajoute un décor statique en triangles au monde physique (bâtiment, niveau entier...). */
export function addStaticMesh(world: PhysicsWorld, root: Object3D, filter?: (mesh: Mesh) => boolean): Body {
  return world.add({ type: 'static', shape: Shapes.trimesh(trimeshFromObject(root, filter)), userData: root });
}

/**
 * Affichage filaire des colliders (touche de debug). Couleurs :
 * gris = statique, vert = dynamique, bleu = endormi, jaune = cinématique, magenta = trigger.
 */
export class PhysicsDebugView {
  readonly object: LineSegments;
  private positions: Float32Array;
  private colors: Float32Array;
  private capacity: number;
  private n = 0;

  constructor(private readonly world: PhysicsWorld, maxSegments = 60000) {
    this.capacity = maxSegments * 2;
    this.positions = new Float32Array(this.capacity * 3);
    this.colors = new Float32Array(this.capacity * 3);
    const geo = new BufferGeometry();
    geo.setAttribute('position', new BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new BufferAttribute(this.colors, 3));
    this.object = new LineSegments(geo, new LineBasicMaterial({ vertexColors: true, depthTest: false, transparent: true, opacity: 0.85 }));
    this.object.frustumCulled = false;
    this.object.renderOrder = 9999;
    this.object.raycast = () => {};
  }

  private c = [0, 0, 0];

  private seg(ax: number, ay: number, az: number, bx: number, by: number, bz: number): void {
    if (this.n + 2 > this.capacity) return;
    let i = this.n * 3;
    this.positions[i] = ax; this.positions[i + 1] = ay; this.positions[i + 2] = az;
    this.colors[i] = this.c[0]; this.colors[i + 1] = this.c[1]; this.colors[i + 2] = this.c[2];
    i += 3;
    this.positions[i] = bx; this.positions[i + 1] = by; this.positions[i + 2] = bz;
    this.colors[i] = this.c[0]; this.colors[i + 1] = this.c[1]; this.colors[i + 2] = this.c[2];
    this.n += 2;
  }

  private box(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): void {
    const xs = [minX, maxX], ys = [minY, maxY], zs = [minZ, maxZ];
    for (const y of ys) for (const z of zs) this.seg(minX, y, z, maxX, y, z);
    for (const x of xs) for (const z of zs) this.seg(x, minY, z, x, maxY, z);
    for (const x of xs) for (const y of ys) this.seg(x, y, minZ, x, y, maxZ);
  }

  private circle(cx: number, cy: number, cz: number, r: number, axis: 0 | 1 | 2, from = 0, to = Math.PI * 2): void {
    const steps = 16;
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i <= steps; i++) {
      const a = from + ((to - from) * i) / steps;
      const u = Math.cos(a) * r, w = Math.sin(a) * r;
      const x = axis === 0 ? cx : cx + u;
      const y = axis === 1 ? cy : axis === 0 ? cy + u : cy + w;
      const z = axis === 2 ? cz : axis === 0 ? cz + w : cz + w;
      if (i > 0) this.seg(px, py, pz, x, y, z);
      px = x; py = y; pz = z;
    }
  }

  update(): void {
    this.n = 0;
    for (const b of this.world.allBodies) {
      if (b.isTrigger) this.c = [1, 0.2, 1];
      else if (b.type === 'static') this.c = [0.6, 0.6, 0.6];
      else if (b.type === 'kinematic') this.c = [1, 0.85, 0.2];
      else if (b.sleeping) this.c = [0.3, 0.5, 1];
      else this.c = [0.2, 1, 0.3];
      const p = b.position;
      const s = b.shape;
      if (s.type === 'box') {
        const e = s.halfExtents;
        this.box(p.x - e.x, p.y - e.y, p.z - e.z, p.x + e.x, p.y + e.y, p.z + e.z);
      } else if (s.type === 'sphere' || s.type === 'capsule') {
        const h = halfHeightOf(s), r = s.radius;
        this.circle(p.x, p.y + h, p.z, r, 1);
        this.circle(p.x, p.y - h, p.z, r, 1);
        if (h > 0) {
          for (const [dx, dz] of [[r, 0], [-r, 0], [0, r], [0, -r]]) this.seg(p.x + dx, p.y - h, p.z + dz, p.x + dx, p.y + h, p.z + dz);
          this.circle(p.x, p.y + h, p.z, r, 2, 0, Math.PI);
          this.circle(p.x, p.y - h, p.z, r, 2, Math.PI, Math.PI * 2);
          this.circle(p.x, p.y + h, p.z, r, 0, -Math.PI / 2, Math.PI / 2);
          this.circle(p.x, p.y - h, p.z, r, 0, Math.PI / 2, Math.PI * 1.5);
        } else {
          this.circle(p.x, p.y, p.z, r, 0);
          this.circle(p.x, p.y, p.z, r, 2);
        }
      } else {
        const a = b.aabb;
        this.box(a.minX, a.minY, a.minZ, a.maxX, a.maxY, a.maxZ);
      }
    }
    const geo = this.object.geometry;
    geo.setDrawRange(0, this.n);
    (geo.getAttribute('position') as BufferAttribute).needsUpdate = true;
    (geo.getAttribute('color') as BufferAttribute).needsUpdate = true;
  }

  dispose(): void {
    this.object.removeFromParent();
    this.object.geometry.dispose();
    (this.object.material as LineBasicMaterial).dispose();
  }
}
