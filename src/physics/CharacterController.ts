import { Body, Layers } from './Body';
import type { PhysicsWorld } from './PhysicsWorld';
import { Shapes, type CapsuleShape } from './shapes';
import { type XYZ, Vec3 } from './vec';

export interface CharacterOptions {
  position?: XYZ;
  radius?: number;
  /** Hauteur totale (pieds → tête). */
  height?: number;
  /** Pente maximale franchissable (degrés). */
  maxSlope?: number;
  /** Hauteur de marche franchissable automatiquement (escaliers). */
  stepHeight?: number;
  /** Vitesse verticale du saut. */
  jumpSpeed?: number;
  /** Accélération au sol / en l'air (unités/s²). */
  groundAccel?: number;
  airAccel?: number;
  /** Multiplicateur de gravité. */
  gravityScale?: number;
  /** Temps de grâce pour sauter après avoir quitté le sol (s). */
  coyoteTime?: number;
  /** Force avec laquelle le personnage pousse les objets dynamiques. */
  pushStrength?: number;
  layer?: number;
  mask?: number;
  userData?: unknown;
}

/**
 * Contrôleur de personnage (FPS ou 3e personne) : capsule cinématique avec glissement le long des murs,
 * pentes, marches, collage au sol en descente, saut avec « coyote time », poussée des objets.
 *
 * ```ts
 * // dans fixedUpdate(dt)
 * const dir = input.vector('moveX', 'moveZ');        // -1..1
 * player.move({ x: dir.x * 6, z: dir.y * 6 }, dt, input.consume('jump'));
 * // dans update() : camera.position.copy(player.interpolatedEye(alpha))
 * ```
 */
export class CharacterController {
  readonly body: Body;
  readonly velocity = new Vec3();
  readonly groundNormal = new Vec3(0, 1, 0);
  grounded = false;
  /** Vrai pendant le pas où le personnage vient d'atterrir (sons de pas, particules). */
  justLanded = false;
  /** Vitesse verticale à l'atterrissage (dégâts de chute). */
  landingSpeed = 0;

  radius: number;
  height: number;
  maxSlope: number;
  stepHeight: number;
  jumpSpeed: number;
  groundAccel: number;
  airAccel: number;
  gravityScale: number;
  coyoteTime: number;
  pushStrength: number;
  /** Hauteur des yeux depuis le centre de la capsule. */
  eyeOffset: number;

  private slopeCos: number;
  private airTime = 0;
  private jumpedRecently = false;
  private readonly shape: CapsuleShape;
  private readonly tmp = new Vec3();
  private readonly eye = new Vec3();

  constructor(
    private readonly world: PhysicsWorld,
    o: CharacterOptions = {},
  ) {
    this.radius = o.radius ?? 0.4;
    this.height = o.height ?? 1.8;
    this.maxSlope = o.maxSlope ?? 50;
    this.slopeCos = Math.cos((this.maxSlope * Math.PI) / 180);
    this.stepHeight = o.stepHeight ?? 0.35;
    this.jumpSpeed = o.jumpSpeed ?? 8;
    this.groundAccel = o.groundAccel ?? 60;
    this.airAccel = o.airAccel ?? 15;
    this.gravityScale = o.gravityScale ?? 1;
    this.coyoteTime = o.coyoteTime ?? 0.12;
    this.pushStrength = o.pushStrength ?? 2;
    this.eyeOffset = this.height / 2 - 0.15;
    this.shape = Shapes.capsule(this.radius, this.height);
    this.body = world.add(
      new Body({
        type: 'kinematic',
        shape: this.shape,
        position: o.position,
        layer: o.layer ?? Layers.Player,
        mask: o.mask ?? Layers.All,
        userData: o.userData,
      }),
    );
  }

  get position(): Vec3 {
    return this.body.position;
  }

  /** Position des pieds. */
  get feet(): Vec3 {
    return this.tmp.set(this.body.position.x, this.body.position.y - this.height / 2, this.body.position.z);
  }

  /** Position des yeux interpolée pour la caméra (fluide même à 144 Hz). */
  interpolatedEye(alpha: number): Vec3 {
    this.body.interpolate(alpha, this.eye);
    this.eye.y += this.eyeOffset;
    return this.eye;
  }

  teleport(p: XYZ): void {
    this.body.teleport(p);
    this.velocity.set(0, 0, 0);
  }

  /**
   * Avance le personnage d'un pas fixe.
   * @param wish vitesse horizontale souhaitée (unités/s), déjà orientée selon la caméra
   * @param jump demande de saut (utiliser `input.consume('jump')`)
   */
  move(wish: { x: number; z: number }, dt: number, jump = false): void {
    const v = this.velocity;
    const g = this.world.gravity;
    this.justLanded = false;

    // Accélération horizontale vers la vitesse voulue.
    const accel = (this.grounded ? this.groundAccel : this.airAccel) * dt;
    const dx = wish.x - v.x, dz = wish.z - v.z;
    const dl = Math.hypot(dx, dz);
    if (dl <= accel) { v.x = wish.x; v.z = wish.z; }
    else { v.x += (dx / dl) * accel; v.z += (dz / dl) * accel; }

    // Saut (avec coyote time).
    if (jump && (this.grounded || (this.airTime < this.coyoteTime && !this.jumpedRecently))) {
      v.y = this.jumpSpeed;
      this.grounded = false;
      this.jumpedRecently = true;
    }

    // Gravité appliquée même au sol : la capsule « appuie » sur le sol, ce qui maintient le contact.
    v.y += g.y * this.gravityScale * dt;

    const wasGrounded = this.grounded;
    const fallSpeed = v.y;
    this.body.previousPosition.copy(this.body.position);

    this.slide(v.x * dt, v.y * dt, v.z * dt);

    // Collage au sol en descente de pente / d'escalier.
    if (wasGrounded && !this.grounded && v.y <= 0) this.snapDown();

    if (this.grounded) {
      if (!wasGrounded) {
        this.justLanded = true;
        this.landingSpeed = -fallSpeed;
      }
      this.airTime = 0;
      this.jumpedRecently = false;
      if (v.y < 0) v.y = 0;
    } else {
      this.airTime += dt;
    }
    this.body.updateAabb();
  }

  /** Déplacement avec glissement, découpé en petits pas pour ne pas traverser les murs. */
  private slide(mx: number, my: number, mz: number): void {
    const len = Math.hypot(mx, my, mz);
    const steps = Math.max(1, Math.ceil(len / (this.radius * 0.5)));
    this.grounded = false;
    const p = this.body.position;
    for (let i = 0; i < steps; i++) {
      p.x += mx / steps;
      p.y += my / steps;
      p.z += mz / steps;
      const blocked = this.resolve();
      // Bloqué par un obstacle bas au sol : tentative de montée de marche.
      if (blocked && this.stepHeight > 0 && (this.grounded || this.airTime < this.coyoteTime)) {
        this.tryStep(mx, mz);
      }
    }
  }

  /** Sort la capsule des obstacles. Renvoie true si un mur (non praticable) a bloqué. */
  private resolve(): boolean {
    const p = this.body.position;
    const v = this.velocity;
    let blocked = false;
    for (let iter = 0; iter < 4; iter++) {
      let any = false;
      this.world.contacts(this.shape, p, { ignore: this.body, mask: this.body.mask }, (other, c) => {
        if (!this.body.canCollideWith(other)) return;
        const n = c.normal;
        if (other.type === 'dynamic' && other.invMass > 0) {
          // On pousse les objets légers au lieu d'être bloqué net.
          const push = Math.min(1, this.pushStrength * other.invMass);
          other.position.addScaled(n, -c.depth * push);
          other.velocity.addScaled(n, -Math.max(0, -n.dot(v)) * push);
          other.wake();
          other.updateAabb();
          c.depth *= 1 - push;
          if (c.depth <= 1e-4) return;
        }
        any = true;
        if (n.y >= this.slopeCos) {
          // Sol praticable : on remonte verticalement (pas de glissade sur les pentes).
          p.y += c.depth / n.y;
          this.grounded = true;
          this.groundNormal.copy(n);
        } else {
          p.addScaled(n, c.depth);
          if (n.y < -0.3 && v.y > 0) v.y = 0; // plafond
          const vn = v.dot(n);
          if (vn < 0) v.addScaled(n, -vn);
          if (Math.abs(n.y) < 0.3) blocked = true;
        }
      });
      if (!any) break;
    }
    return blocked;
  }

  /**
   * Montée de marche : un rayon descendant juste devant la capsule cherche le dessus de la marche.
   * Si elle est assez basse et praticable, et qu'il y a la place au-dessus, on soulève le personnage.
   */
  private tryStep(mx: number, mz: number): void {
    const len = Math.hypot(mx, mz);
    if (len < 1e-6) return;
    const p = this.body.position;
    const dx = mx / len, dz = mz / len;
    const feetY = p.y - this.height / 2;
    const reach = this.radius + 0.05;
    const hit = this.world.raycast(
      { x: p.x + dx * reach, y: feetY + this.stepHeight + 0.02, z: p.z + dz * reach },
      { x: 0, y: -1, z: 0 },
      this.stepHeight + 0.05,
      { ignore: this.body, mask: this.body.mask },
    );
    if (!hit || hit.normal.y < this.slopeCos) return;
    const rise = hit.point.y - feetY;
    if (rise <= 0.005 || rise > this.stepHeight) return;
    const y0 = p.y;
    p.y += rise + 0.01;
    if (this.hasContact()) {
      p.y = y0; // pas la place (plafond bas)
      return;
    }
    this.grounded = true;
    if (this.velocity.y < 0) this.velocity.y = 0;
  }

  private hasContact(): boolean {
    let hit = false;
    this.world.contacts(this.shape, this.body.position, { ignore: this.body, mask: this.body.mask }, (other) => {
      if (other.type !== 'dynamic' && this.body.canCollideWith(other)) hit = true;
    });
    return hit;
  }

  private snapDown(): void {
    const p = this.body.position;
    const y0 = p.y;
    p.y -= this.stepHeight;
    const v = this.velocity.clone();
    this.resolve();
    if (!this.grounded) {
      p.y = y0;
      this.velocity.copy(v);
    }
  }

  /** Retire le personnage du monde physique. */
  dispose(): void {
    this.world.remove(this.body);
  }
}
