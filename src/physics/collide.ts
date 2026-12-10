import {
  type BoxShape,
  type Heightfield,
  type Shape,
  type TriMesh,
  halfHeightOf,
  isRound,
} from './shapes';
import { closestPointOnSegment, closestPointOnTriangle, type XYZ, Vec3 } from './vec';

/** Résultat d'un test de collision : `normal` pousse A hors de B, de `depth` unités. */
export interface Contact {
  normal: Vec3;
  depth: number;
}

export const createContact = (): Contact => ({ normal: new Vec3(), depth: 0 });

const tmpA = new Vec3();
const tmpB = new Vec3();
const tmpC = new Vec3();
const tmpP = new Vec3();
const tmpQ = new Vec3();
const tmpS = new Vec3();
const tmpN = new Vec3();
const segA = new Vec3();
const segB = new Vec3();

/**
 * Test de collision générique entre deux formes positionnées.
 * Renvoie true et remplit `out` si elles se chevauchent.
 */
export function collide(sa: Shape, pa: XYZ, sb: Shape, pb: XYZ, out: Contact): boolean {
  if (isRound(sa)) {
    const ra = sa.radius, ha = halfHeightOf(sa);
    switch (sb.type) {
      case 'sphere':
      case 'capsule':
        return roundRound(pa, ra, ha, pb, sb.radius, halfHeightOf(sb), out);
      case 'box':
        return roundBox(pa, ra, ha, pb, sb, out);
      case 'heightfield':
        return roundHeightfield(pa, ra, ha, pb, sb.field, out);
      case 'trimesh':
        return roundTrimesh(pa, ra, ha, pb, sb.mesh, out);
    }
  }
  if (sa.type === 'box') {
    switch (sb.type) {
      case 'sphere':
      case 'capsule':
        if (roundBox(pb, sb.radius, halfHeightOf(sb), pa, sa, out)) {
          out.normal.scale(-1);
          return true;
        }
        return false;
      case 'box':
        return boxBox(pa, sa, pb, sb, out);
      case 'heightfield':
        return boxHeightfield(pa, sa, pb, sb.field, out);
      case 'trimesh': {
        // Approximation : la boîte est traitée comme une capsule englobée.
        const e = sa.halfExtents;
        const r = Math.min(e.x, e.z);
        return roundTrimesh(pa, r, Math.max(0, e.y - r), pb, sb.mesh, out);
      }
    }
  }
  // Statique contre statique, ou ordre inversé : on inverse le test.
  if (isRound(sb) || sb.type === 'box') {
    if (collide(sb, pb, sa, pa, out)) {
      out.normal.scale(-1);
      return true;
    }
  }
  return false;
}

/** Deux segments verticaux gonflés (sphère = capsule de hauteur nulle). */
function roundRound(pa: XYZ, ra: number, ha: number, pb: XYZ, rb: number, hb: number, out: Contact): boolean {
  // Les deux segments sont verticaux : on cherche la paire de points la plus proche sur Y.
  const aMin = pa.y - ha, aMax = pa.y + ha;
  const bMin = pb.y - hb, bMax = pb.y + hb;
  let ya: number, yb: number;
  if (aMax < bMin) { ya = aMax; yb = bMin; }
  else if (bMax < aMin) { ya = aMin; yb = bMax; }
  else { ya = yb = (Math.max(aMin, bMin) + Math.min(aMax, bMax)) / 2; }

  const dx = pa.x - pb.x, dy = ya - yb, dz = pa.z - pb.z;
  const d2 = dx * dx + dy * dy + dz * dz;
  const r = ra + rb;
  if (d2 >= r * r) return false;
  const d = Math.sqrt(d2);
  if (d > 1e-6) out.normal.set(dx / d, dy / d, dz / d);
  else out.normal.set(0, 1, 0);
  out.depth = r - d;
  return true;
}

function roundBox(pa: XYZ, r: number, h: number, pb: XYZ, box: BoxShape, out: Contact): boolean {
  const e = box.halfExtents;
  const minX = pb.x - e.x, maxX = pb.x + e.x;
  const minY = pb.y - e.y, maxY = pb.y + e.y;
  const minZ = pb.z - e.z, maxZ = pb.z + e.z;

  // Point du segment le plus proche de la boîte (segment vertical → seul Y varie).
  const s0 = pa.y - h, s1 = pa.y + h;
  let sy: number;
  if (s1 < minY) sy = s1;
  else if (s0 > maxY) sy = s0;
  else sy = Math.min(Math.max((Math.max(s0, minY) + Math.min(s1, maxY)) / 2, s0), s1);

  const qx = Math.min(Math.max(pa.x, minX), maxX);
  const qy = Math.min(Math.max(sy, minY), maxY);
  const qz = Math.min(Math.max(pa.z, minZ), maxZ);
  const dx = pa.x - qx, dy = sy - qy, dz = pa.z - qz;
  const d2 = dx * dx + dy * dy + dz * dz;

  if (d2 > 1e-12) {
    if (d2 >= r * r) return false;
    const d = Math.sqrt(d2);
    out.normal.set(dx / d, dy / d, dz / d);
    out.depth = r - d;
    return true;
  }

  // Centre du segment à l'intérieur de la boîte : sortie par l'axe le moins profond.
  const px = Math.min(maxX - pa.x, pa.x - minX);
  const pz = Math.min(maxZ - pa.z, pa.z - minZ);
  const up = maxY - s0;
  const down = s1 - minY;
  let best = px, axis = 0;
  if (pz < best) { best = pz; axis = 2; }
  if (up < best) { best = up; axis = 1; }
  if (down < best) { best = down; axis = 3; }
  switch (axis) {
    case 0: out.normal.set(pa.x > pb.x ? 1 : -1, 0, 0); break;
    case 2: out.normal.set(0, 0, pa.z > pb.z ? 1 : -1); break;
    case 1: out.normal.set(0, 1, 0); break;
    default: out.normal.set(0, -1, 0);
  }
  out.depth = best + r;
  return true;
}

function boxBox(pa: XYZ, a: BoxShape, pb: XYZ, b: BoxShape, out: Contact): boolean {
  const ox = a.halfExtents.x + b.halfExtents.x - Math.abs(pa.x - pb.x);
  if (ox <= 0) return false;
  const oy = a.halfExtents.y + b.halfExtents.y - Math.abs(pa.y - pb.y);
  if (oy <= 0) return false;
  const oz = a.halfExtents.z + b.halfExtents.z - Math.abs(pa.z - pb.z);
  if (oz <= 0) return false;
  if (oy <= ox && oy <= oz) {
    out.normal.set(0, pa.y >= pb.y ? 1 : -1, 0);
    out.depth = oy;
  } else if (ox <= oz) {
    out.normal.set(pa.x >= pb.x ? 1 : -1, 0, 0);
    out.depth = ox;
  } else {
    out.normal.set(0, 0, pa.z >= pb.z ? 1 : -1);
    out.depth = oz;
  }
  return true;
}

function roundHeightfield(pa: XYZ, r: number, h: number, pb: XYZ, field: Heightfield, out: Contact): boolean {
  // Seule la sphère du bas de la capsule peut toucher le sol.
  const cx = pa.x - pb.x, cy = pa.y - h - pb.y, cz = pa.z - pb.z;
  const height = field.sample(cx, cz, tmpN);
  if (Number.isNaN(height)) return false;
  // Distance signée du centre au plan local du terrain.
  const dist = (cy - height) * tmpN.y;
  if (dist >= r) return false;
  out.normal.copy(tmpN);
  out.depth = r - dist;
  return true;
}

function boxHeightfield(pa: XYZ, box: BoxShape, pb: XYZ, field: Heightfield, out: Contact): boolean {
  const e = box.halfExtents;
  const bottom = pa.y - e.y - pb.y;
  let best = 0;
  let found = false;
  for (let i = 0; i < 5; i++) {
    const x = pa.x - pb.x + (i === 4 ? 0 : i & 1 ? e.x : -e.x);
    const z = pa.z - pb.z + (i === 4 ? 0 : i & 2 ? e.z : -e.z);
    const height = field.sample(x, z, tmpN);
    if (Number.isNaN(height)) continue;
    const pen = (height - bottom) * tmpN.y;
    if (pen > best) {
      best = pen;
      out.normal.copy(tmpN);
      found = true;
    }
  }
  if (!found) return false;
  out.depth = best;
  return true;
}

function roundTrimesh(pa: XYZ, r: number, h: number, pb: XYZ, mesh: TriMesh, out: Contact): boolean {
  // Coordonnées locales au maillage.
  const lx = pa.x - pb.x, ly = pa.y - pb.y, lz = pa.z - pb.z;
  segA.set(lx, ly - h, lz);
  segB.set(lx, ly + h, lz);
  const box = { minX: lx - r, maxX: lx + r, minY: ly - h - r, maxY: ly + h + r, minZ: lz - r, maxZ: lz + r };
  let bestDepth = 0;
  let found = false;
  const center = tmpP.set(lx, ly, lz);

  mesh.queryAabb(box, (t) => {
    mesh.triangle(t, tmpA, tmpB, tmpC);
    // Projections alternées segment ↔ triangle (deux ensembles convexes) → paire la plus proche.
    closestPointOnTriangle(center, tmpA, tmpB, tmpC, tmpQ);
    closestPointOnSegment(tmpQ, segA, segB, tmpS);
    for (let k = 0; k < 3 && h > 0; k++) {
      closestPointOnTriangle(tmpS, tmpA, tmpB, tmpC, tmpQ);
      closestPointOnSegment(tmpQ, segA, segB, tmpS);
    }
    closestPointOnTriangle(tmpS, tmpA, tmpB, tmpC, tmpQ);
    const dx = tmpS.x - tmpQ.x, dy = tmpS.y - tmpQ.y, dz = tmpS.z - tmpQ.z;
    const d2 = dx * dx + dy * dy + dz * dz;
    if (d2 >= r * r) return;

    let depth: number;
    if (d2 > 1e-10) {
      const d = Math.sqrt(d2);
      depth = r - d;
      if (depth > bestDepth) {
        bestDepth = depth;
        out.normal.set(dx / d, dy / d, dz / d);
        found = true;
      }
    } else {
      // Le segment traverse le triangle : on sort du côté du centre de la capsule.
      tmpN.subVectors(tmpB, tmpA).crossVectors(tmpN, tmpS.subVectors(tmpC, tmpA)).normalize();
      if (tmpN.dot(tmpS.subVectors(center, tmpA)) < 0) tmpN.scale(-1);
      const da = tmpN.dot(tmpS.subVectors(segA, tmpA));
      const db = tmpN.dot(tmpS.subVectors(segB, tmpA));
      depth = r - Math.min(da, db);
      if (depth > bestDepth) {
        bestDepth = depth;
        out.normal.copy(tmpN);
        found = true;
      }
    }
  });
  if (found) out.depth = bestDepth;
  return found;
}
