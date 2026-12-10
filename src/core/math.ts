/** Petites fonctions mathématiques utilisées partout dans le moteur et les jeux. */

export const TAU = Math.PI * 2;
export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export const clamp = (v: number, min: number, max: number): number => (v < min ? min : v > max ? max : v);
export const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);
export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
export const inverseLerp = (a: number, b: number, v: number): number => (a === b ? 0 : (v - a) / (b - a));
export const remap = (v: number, inMin: number, inMax: number, outMin: number, outMax: number): number =>
  lerp(outMin, outMax, inverseLerp(inMin, inMax, v));

export const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
};

/**
 * Lissage indépendant du framerate.
 * `lambda` ≈ vitesse de convergence (plus grand = plus rapide). Remplace `lerp(a, b, 0.1)` dans update().
 */
export const damp = (current: number, target: number, lambda: number, dt: number): number =>
  lerp(current, target, 1 - Math.exp(-lambda * dt));

/** Différence d'angle la plus courte, dans [-PI, PI]. */
export const angleDelta = (from: number, to: number): number => {
  let d = (to - from) % TAU;
  if (d > Math.PI) d -= TAU;
  else if (d < -Math.PI) d += TAU;
  return d;
};

export const lerpAngle = (from: number, to: number, t: number): number => from + angleDelta(from, to) * t;
export const dampAngle = (from: number, to: number, lambda: number, dt: number): number =>
  from + angleDelta(from, to) * (1 - Math.exp(-lambda * dt));

/** Rapproche `current` de `target` d'au plus `maxDelta`. */
export const moveTowards = (current: number, target: number, maxDelta: number): number =>
  Math.abs(target - current) <= maxDelta ? target : current + Math.sign(target - current) * maxDelta;
