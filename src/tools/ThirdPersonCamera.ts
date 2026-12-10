import type { Object3D } from 'three';
import type { Body } from '../physics/Body';
import type { PhysicsWorld } from '../physics/PhysicsWorld';
import type { XYZ } from '../physics/vec';

export interface ThirdPersonOptions {
  /** Distance caméra ↔ personnage. */
  distance?: number;
  minDistance?: number;
  maxDistance?: number;
  /** Hauteur du point visé au-dessus de la cible (≈ épaules). */
  height?: number;
  /** Décalage latéral (vue « par-dessus l'épaule »). 0 = centré. Les changements sont lissés. */
  shoulder?: number;
  /** Limites de l'angle vertical (radians). Positif = caméra au-dessus. */
  minPitch?: number;
  maxPitch?: number;
  /** Sensibilité souris (radians par pixel). */
  sensitivity?: number;
  /** Inverser l'axe vertical. */
  invertY?: boolean;
  /** Vitesse de suivi de la cible (plus grand = plus rigide). */
  followSpeed?: number;
  /** Marge entre la caméra et les murs. */
  collisionRadius?: number;
  /** Couches qui bloquent la caméra (par défaut : décor statique). */
  collisionMask?: number;
}

/**
 * Caméra orbitale à la 3e personne (style Zelda / Souls) :
 * rotation souris ou stick, zoom molette, suivi lissé, et anti-traversée des murs par raycast.
 *
 * ```ts
 * const cam = new ThirdPersonCamera(scene.camera, scene.physics);
 * // update() :
 * cam.rotate(input.mouseDelta.x, input.mouseDelta.y);
 * cam.zoom(input.wheel);
 * cam.update(player.interpolatedEye(alpha), dt, player.body);
 * const f = cam.forward; // direction « devant » horizontale, pour orienter les déplacements
 * ```
 */
export class ThirdPersonCamera {
  yaw = 0;
  pitch = 0.35;
  distance: number;
  minDistance: number;
  maxDistance: number;
  height: number;
  shoulder: number;
  minPitch: number;
  maxPitch: number;
  sensitivity: number;
  invertY: boolean;
  followSpeed: number;
  collisionRadius: number;
  collisionMask: number | undefined;

  /** Distance réelle (réduite quand un mur est entre la caméra et le personnage). */
  private current: number;
  /** Décalage d'épaule réellement appliqué (suit `shoulder` en douceur : activation du shift lock...). */
  private currentShoulder: number;
  private pivot = { x: 0, y: 0, z: 0 };
  private initialized = false;
  private shake = 0;
  private shakeTime = 0;

  constructor(
    private readonly camera: Object3D,
    private readonly physics?: PhysicsWorld,
    o: ThirdPersonOptions = {},
  ) {
    this.distance = o.distance ?? 6;
    this.minDistance = o.minDistance ?? 1.5;
    this.maxDistance = o.maxDistance ?? 12;
    this.height = o.height ?? 1.5;
    this.shoulder = o.shoulder ?? 0;
    this.minPitch = o.minPitch ?? -0.6;
    this.maxPitch = o.maxPitch ?? 1.2;
    this.sensitivity = o.sensitivity ?? 0.0025;
    this.invertY = o.invertY ?? false;
    this.followSpeed = o.followSpeed ?? 18;
    this.collisionRadius = o.collisionRadius ?? 0.25;
    this.collisionMask = o.collisionMask;
    this.current = this.distance;
    this.currentShoulder = this.shoulder;
  }

  /** Direction horizontale « devant » la caméra (normalisée). */
  get forward(): { x: number; z: number } {
    return { x: -Math.sin(this.yaw), z: -Math.cos(this.yaw) };
  }

  /** Direction horizontale « à droite » de la caméra. */
  get right(): { x: number; z: number } {
    return { x: Math.cos(this.yaw), z: -Math.sin(this.yaw) };
  }

  /** Convertit une entrée (x = droite, y = avant) en direction monde relative à la caméra. */
  toWorld(x: number, y: number): { x: number; z: number } {
    const f = this.forward, r = this.right;
    return { x: r.x * x + f.x * y, z: r.z * x + f.z * y };
  }

  /** Rotation en pixels de souris (ou valeurs de stick × vitesse). */
  rotate(dx: number, dy: number): void {
    this.yaw -= dx * this.sensitivity;
    this.pitch += dy * this.sensitivity * (this.invertY ? -1 : 1);
    this.pitch = Math.min(this.maxPitch, Math.max(this.minPitch, this.pitch));
  }

  zoom(steps: number): void {
    if (steps === 0) return;
    this.distance = Math.min(this.maxDistance, Math.max(this.minDistance, this.distance * (1 + steps * 0.1)));
  }

  /** Secousse de caméra (impact, explosion). `intensity` en mètres. */
  addShake(intensity: number, duration = 0.25): void {
    this.shake = Math.max(this.shake, intensity);
    this.shakeTime = Math.max(this.shakeTime, duration);
  }

  /** Place la caméra immédiatement (téléportation, changement de scène). */
  snap(target: XYZ): void {
    this.initialized = false;
    this.update(target, 0);
  }

  update(target: XYZ, dt: number, ignore?: Body): void {
    const p = this.pivot;
    const tx = target.x, ty = target.y + this.height, tz = target.z;
    if (!this.initialized || dt <= 0) {
      p.x = tx; p.y = ty; p.z = tz;
      this.initialized = true;
    } else {
      const k = 1 - Math.exp(-this.followSpeed * dt);
      p.x += (tx - p.x) * k;
      p.y += (ty - p.y) * k;
      p.z += (tz - p.z) * k;
    }

    // Point d'orbite décalé sur l'épaule.
    const r = this.right;
    this.currentShoulder = dt > 0 ? this.currentShoulder + (this.shoulder - this.currentShoulder) * (1 - Math.exp(-10 * dt)) : this.shoulder;
    const sh = this.currentShoulder;
    const ox = p.x + r.x * sh, oy = p.y, oz = p.z + r.z * sh;
    const cp = Math.cos(this.pitch);
    const dir = { x: Math.sin(this.yaw) * cp, y: Math.sin(this.pitch), z: Math.cos(this.yaw) * cp };

    // Collision : la caméra s'arrête devant le premier obstacle.
    let wanted = this.distance;
    if (this.physics) {
      const hit = this.physics.raycast({ x: ox, y: oy, z: oz }, dir, this.distance + this.collisionRadius, {
        mask: this.collisionMask,
        ignore,
      });
      if (hit) wanted = Math.max(this.minDistance * 0.5, hit.distance - this.collisionRadius);
    }
    // Rapprochement instantané (pas de mur traversé), éloignement en douceur.
    if (wanted < this.current || dt <= 0) this.current = wanted;
    else this.current += (wanted - this.current) * (1 - Math.exp(-6 * dt));

    let sx = 0, sy = 0;
    if (this.shakeTime > 0 && dt > 0) {
      this.shakeTime -= dt;
      sx = (Math.random() * 2 - 1) * this.shake;
      sy = (Math.random() * 2 - 1) * this.shake;
      if (this.shakeTime <= 0) this.shake = 0;
    }

    const c = this.current;
    this.camera.position.set(ox + dir.x * c + sx, oy + dir.y * c + sy, oz + dir.z * c);
    this.camera.lookAt(ox, oy, oz);
  }
}
