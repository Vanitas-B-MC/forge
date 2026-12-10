import { BufferAttribute, BufferGeometry, Color, Mesh, MeshStandardMaterial, type Material } from 'three';
import { Heightfield } from '../physics/shapes';

export interface TerrainOptions {
  /** Taille (m) sur X et Z. */
  width: number;
  depth: number;
  /** Nombre de cellules sur X / Z (le maillage a segments+1 sommets par côté). */
  segmentsX: number;
  segmentsZ: number;
  /** Hauteur en (x, z) monde, centrée sur l'origine. */
  height: (x: number, z: number) => number;
  /** Couleur de sommet selon la hauteur et la pente (0 = plat, 1 = vertical). */
  color?: (height: number, slope: number, x: number, z: number) => Color | number;
  material?: Material;
  /** Ombrage plat (look low poly). */
  flatShading?: boolean;
}

export interface Terrain {
  mesh: Mesh;
  /** À passer à `Shapes.heightfield(...)` : collisions identiques au maillage affiché. */
  heightfield: Heightfield;
  heightAt(x: number, z: number): number;
}

/**
 * Terrain généré par une fonction de hauteur, avec son collider physique exact.
 *
 * ```ts
 * const noise = new Noise('seed');
 * const terrain = createTerrain({
 *   width: 200, depth: 200, segmentsX: 128, segmentsZ: 128,
 *   height: (x, z) => noise.fbm2(x * 0.01, z * 0.01) * 20,
 *   color: (h) => (h > 10 ? 0xffffff : 0x4a7a3a),
 * });
 * scene.add(terrain.mesh);
 * scene.physics.add({ type: 'static', shape: Shapes.heightfield(terrain.heightfield) });
 * ```
 */
export function createTerrain(o: TerrainOptions): Terrain {
  const cols = o.segmentsX + 1;
  const rows = o.segmentsZ + 1;
  const cellX = o.width / o.segmentsX;
  const cellZ = o.depth / o.segmentsZ;
  if (Math.abs(cellX - cellZ) > 1e-6) throw new Error('[Forge Terrain] les cellules doivent être carrées (width/segmentsX = depth/segmentsZ)');
  const ox = -o.width / 2;
  const oz = -o.depth / 2;

  const heights = new Float32Array(cols * rows);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) heights[r * cols + c] = o.height(ox + c * cellX, oz + r * cellZ);
  const field = new Heightfield(heights, cols, rows, cellX, ox, oz);

  let geometry = new BufferGeometry();
  const positions = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      positions[i * 3] = ox + c * cellX;
      positions[i * 3 + 1] = heights[i];
      positions[i * 3 + 2] = oz + r * cellZ;
      uvs[i * 2] = c / (cols - 1);
      uvs[i * 2 + 1] = 1 - r / (rows - 1);
    }
  // Même découpage des cellules que Heightfield.sample : diagonale (c+1,r)-(c,r+1).
  const indices = new Uint32Array(o.segmentsX * o.segmentsZ * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++)
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = a + 1, cc = a + cols, d = cc + 1;
      indices[k++] = a; indices[k++] = cc; indices[k++] = b;
      indices[k++] = b; indices[k++] = cc; indices[k++] = d;
    }
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new BufferAttribute(uvs, 2));
  geometry.setIndex(new BufferAttribute(indices, 1));
  geometry.computeVertexNormals();

  if (o.color) {
    const normals = geometry.getAttribute('normal');
    const colors = new Float32Array(cols * rows * 3);
    const tmp = new Color();
    for (let i = 0; i < cols * rows; i++) {
      const slope = 1 - normals.getY(i);
      const c = o.color(heights[i], slope, positions[i * 3], positions[i * 3 + 2]);
      tmp.set(c as Color);
      colors[i * 3] = tmp.r; colors[i * 3 + 1] = tmp.g; colors[i * 3 + 2] = tmp.b;
    }
    geometry.setAttribute('color', new BufferAttribute(colors, 3));
  }

  if (o.flatShading) {
    geometry = geometry.toNonIndexed();
    geometry.computeVertexNormals();
  }
  geometry.computeBoundingSphere();

  const material =
    o.material ?? new MeshStandardMaterial({ vertexColors: !!o.color, roughness: 0.95, metalness: 0, flatShading: !!o.flatShading });
  const mesh = new Mesh(geometry, material);
  mesh.receiveShadow = true;
  mesh.castShadow = true;
  mesh.name = 'Terrain';

  return { mesh, heightfield: field, heightAt: (x, z) => field.sample(x, z) };
}
