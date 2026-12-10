import { computeAabb, type Shape } from './shapes';
import { type AABB, type XYZ, Vec3 } from './vec';

/**
 * - `static`    : ne bouge jamais (sol, murs). Le plus rapide.
 * - `dynamic`   : soumis à la gravité et aux collisions.
 * - `kinematic` : déplacé par le code (plateformes, personnage), pousse les corps dynamiques.
 */
export type BodyType = 'static' | 'dynamic' | 'kinematic';

export interface BodyOptions {
  type?: BodyType;
  shape: Shape;
  position?: XYZ;
  velocity?: XYZ;
  /** Masse (kg) des corps dynamiques. Défaut : 1. */
  mass?: number;
  /** Rebond 0..1. */
  restitution?: number;
  /** Frottement 0..1. */
  friction?: number;
  /** Amortissement linéaire (résistance de l'air / de l'eau). */
  damping?: number;
  /** Multiplie la gravité (0 = flotte, 0.3 = sous l'eau...). */
  gravityScale?: number;
  /** Zone de détection : ne bloque rien, émet triggerEnter / triggerExit. */
  isTrigger?: boolean;
  /** Couche du corps (bit). Voir `Layers`. */
  layer?: number;
  /** Couches avec lesquelles il entre en collision. */
  mask?: number;
  /** Données libres (entité ECS, référence de jeu...). */
  userData?: unknown;
  /** Autorise la mise en veille quand le corps est immobile. Défaut : true. */
  canSleep?: boolean;
}

/** Couches de collision prédéfinies (masques de bits). Libre à vous d'en ajouter jusqu'à 1 << 30. */
export const Layers = {
  Default: 1 << 0,
  Static: 1 << 1,
  Player: 1 << 2,
  Enemy: 1 << 3,
  Projectile: 1 << 4,
  Trigger: 1 << 5,
  Debris: 1 << 6,
  All: 0x7fffffff,
} as const;

let nextBodyId = 1;

export class Body {
  readonly id = nextBodyId++;
  type: BodyType;
  shape: Shape;
  readonly position: Vec3;
  /** Position au pas fixe précédent : sert à l'interpolation du rendu. */
  readonly previousPosition: Vec3;
  readonly velocity: Vec3;
  /** Force accumulée pour le prochain pas (remise à zéro ensuite). */
  readonly force = new Vec3();
  invMass: number;
  restitution: number;
  friction: number;
  damping: number;
  gravityScale: number;
  isTrigger: boolean;
  layer: number;
  mask: number;
  userData: unknown;
  canSleep: boolean;
  sleeping = false;
  sleepTimer = 0;
  /** Touche le sol (normale de contact orientée vers le haut) au dernier pas. */
  onGround = false;
  readonly groundNormal = new Vec3(0, 1, 0);
  readonly aabb: AABB = { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0 };
  /** @internal clés des cellules occupées dans la grille statique. */
  _cells: number[] = [];
  /** @internal */
  _large = false;
  /** @internal */
  _world: unknown = null;

  constructor(o: BodyOptions) {
    this.type = o.type ?? 'dynamic';
    this.shape = o.shape;
    if (this.type === 'dynamic' && (o.shape.type === 'heightfield' || o.shape.type === 'trimesh')) {
      throw new Error('[Forge Physics] heightfield et trimesh ne peuvent être que statiques');
    }
    this.position = new Vec3().copy(o.position ?? { x: 0, y: 0, z: 0 });
    this.previousPosition = this.position.clone();
    this.velocity = new Vec3().copy(o.velocity ?? { x: 0, y: 0, z: 0 });
    const mass = o.mass ?? 1;
    this.invMass = this.type === 'dynamic' && mass > 0 ? 1 / mass : 0;
    this.restitution = o.restitution ?? 0.1;
    this.friction = o.friction ?? 0.5;
    this.damping = o.damping ?? 0.01;
    this.gravityScale = o.gravityScale ?? 1;
    this.isTrigger = o.isTrigger ?? false;
    this.layer = o.layer ?? (this.isTrigger ? Layers.Trigger : this.type === 'static' ? Layers.Static : Layers.Default);
    this.mask = o.mask ?? Layers.All;
    this.userData = o.userData;
    this.canSleep = o.canSleep ?? true;
    this.updateAabb();
  }

  get mass(): number {
    return this.invMass > 0 ? 1 / this.invMass : Infinity;
  }

  set mass(m: number) {
    this.invMass = this.type === 'dynamic' && m > 0 && Number.isFinite(m) ? 1 / m : 0;
  }

  updateAabb(): void {
    computeAabb(this.shape, this.position, this.aabb);
  }

  wake(): void {
    this.sleeping = false;
    this.sleepTimer = 0;
  }

  /** Impulsion instantanée (explosion, saut, recul). */
  applyImpulse(impulse: XYZ): void {
    if (this.invMass === 0) return;
    this.velocity.addScaled(impulse, this.invMass);
    this.wake();
  }

  /** Force continue appliquée pendant le prochain pas (vent, propulsion). */
  applyForce(force: XYZ): void {
    this.force.add(force);
    this.wake();
  }

  /** Téléporte le corps (sans interpolation de la position précédente). */
  teleport(p: XYZ): void {
    this.position.copy(p);
    this.previousPosition.copy(p);
    this.updateAabb();
    this.wake();
    (this._world as { _moved?: (b: Body) => void } | null)?._moved?.(this);
  }

  /**
   * Déplace un corps cinématique vers `target` pour ce pas fixe (plateforme, ascenseur, porte).
   * À appeler une fois par fixedUpdate ; l'interpolation du rendu reste fluide.
   */
  moveKinematic(target: XYZ): void {
    this.previousPosition.copy(this.position);
    this.position.copy(target);
    this.updateAabb();
  }

  /** Position interpolée pour le rendu (`alpha` fourni par la boucle). */
  interpolate(alpha: number, out: { x: number; y: number; z: number }): typeof out {
    out.x = this.previousPosition.x + (this.position.x - this.previousPosition.x) * alpha;
    out.y = this.previousPosition.y + (this.position.y - this.previousPosition.y) * alpha;
    out.z = this.previousPosition.z + (this.position.z - this.previousPosition.z) * alpha;
    return out;
  }

  canCollideWith(other: Body): boolean {
    return (this.mask & other.layer) !== 0 && (other.mask & this.layer) !== 0;
  }
}
