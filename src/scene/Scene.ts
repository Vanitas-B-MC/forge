import { Color, Fog, FogExp2, PerspectiveCamera, Scene as ThreeScene, type Camera, type ColorRepresentation, type Object3D } from 'three';
import type { Engine } from '../core/Engine';
import type { DebugFolder } from '../tools/Debug';
import { Lifetime, Renderable, RigidBody } from '../ecs/components';
import { World, type Entity } from '../ecs/World';
import { Body, type BodyOptions } from '../physics/Body';
import { PhysicsWorld, type PhysicsWorldOptions } from '../physics/PhysicsWorld';
import type { Manifest } from '../assets/Assets';
import { disposeObject } from '../assets/Assets';

export interface Updatable {
  update(dt: number): void;
}

/**
 * Une scène de jeu (menu, niveau, écran de fin...). Chaque scène possède :
 * - `root`    : la scène Three.js
 * - `camera`  : caméra active (remplaçable)
 * - `world`   : le monde ECS
 * - `physics` : le monde physique
 *
 * Cycle de vie : `preload()` → `init()` → `enter(data)` → [`fixedUpdate` / `update`]* → `exit()` → `dispose()`.
 *
 * ```ts
 * class Level1 extends Scene {
 *   preload() { return { hero: { type: 'gltf', url: 'hero.glb' } }; }
 *   init() { this.add(this.assets.instantiate('hero')); }
 *   update(dt: number) { ... }
 * }
 * ```
 */
export abstract class Scene {
  readonly root = new ThreeScene();
  camera: Camera = new PerspectiveCamera(70, 1, 0.1, 1000);
  readonly world = new World();
  readonly physics: PhysicsWorld;
  /** Mettre à false pour une scène sans physique (menu). */
  physicsEnabled = true;
  /** Fourni par le SceneManager avant `preload()`. */
  engine!: Engine;

  private updatables = new Set<Updatable>();
  private debugFolders: DebugFolder[] = [];

  constructor(physicsOptions?: PhysicsWorldOptions) {
    this.physics = new PhysicsWorld(physicsOptions);
    this.installBuiltinSystems();
  }

  // ----- Raccourcis -----
  get input() { return this.engine.input; }
  get assets() { return this.engine.assets; }
  get audio() { return this.engine.audio; }
  get time() { return this.engine.time; }
  get renderer() { return this.engine.renderer; }
  get postfx() { return this.engine.renderer.postfx; }

  // ----- Cycle de vie (à surcharger) -----

  /** Ressources à charger avant `init()` (manifest), ou chargement manuel (Promise). */
  preload?(): Manifest | Promise<void> | void;
  init?(): void | Promise<void>;
  /** `data` : paramètres passés à `engine.scenes.go(name, data)`. */
  enter?(data?: unknown): void;
  /** Pas fixe (60 Hz) : gameplay, déplacements, IA. */
  fixedUpdate?(dt: number): void;
  /** Chaque frame : caméra, animations, effets, UI. `alpha` = interpolation entre pas fixes. */
  update?(dt: number, alpha: number): void;
  exit?(): void;

  /** Libère tout. Appelée par le SceneManager après `exit()`. Surchargez en appelant `super.dispose()`. */
  dispose(): void {
    this.world.clear();
    this.physics.clear();
    this.updatables.clear();
    for (const f of this.debugFolders) f.remove();
    this.debugFolders = [];
    disposeObject(this.root);
    this.root.clear();
  }

  // ----- Aides -----

  add<T extends Object3D>(object: T): T {
    this.root.add(object);
    return object;
  }

  remove(object: Object3D, dispose = false): void {
    object.removeFromParent();
    if (dispose) disposeObject(object);
  }

  /** Objet mis à jour automatiquement chaque frame (particules, animations...). */
  track<T extends Updatable>(u: T): T {
    this.updatables.add(u);
    return u;
  }

  untrack(u: Updatable): void {
    this.updatables.delete(u);
  }

  /** Dossier du panneau de debug (F3) propre à cette scène, retiré automatiquement à sa fermeture. */
  debugFolder(title: string): DebugFolder {
    const f = this.engine.debug.folder(title);
    this.debugFolders.push(f);
    return f;
  }

  setBackground(color: ColorRepresentation): void {
    this.root.background = new Color(color);
  }

  /** Brouillard linéaire (`near`/`far`) ou exponentiel (`density`). */
  setFog(color: ColorRepresentation, nearOrDensity: number, far?: number): void {
    this.root.fog = far !== undefined ? new Fog(color, nearOrDensity, far) : new FogExp2(color, nearOrDensity);
  }

  /**
   * Crée une entité complète en une ligne : objet affiché + corps physique (+ durée de vie).
   * La position de l'objet suit celle du corps.
   */
  spawn(o: { object?: Object3D; body?: Body | BodyOptions; lifetime?: number } = {}): Entity {
    const e = this.world.create();
    if (o.body) {
      const body = o.body instanceof Body ? o.body : new Body(o.body);
      body.userData ??= e;
      this.world.add(e, RigidBody, { body });
      if (o.object) o.object.position.copy(body.position);
    }
    if (o.object) this.world.add(e, Renderable, { object: o.object });
    if (o.lifetime !== undefined) this.world.add(e, Lifetime, { remaining: o.lifetime });
    return e;
  }

  // ----- Interne -----

  private installBuiltinSystems(): void {
    const w = this.world;
    w.query(Renderable).onEnter((e) => {
      const obj = w.get(e, Renderable).object;
      if (obj && !obj.parent) this.root.add(obj);
    });
    w.query(Renderable).onExit((e) => w.get(e, Renderable).object?.removeFromParent());
    w.query(RigidBody).onEnter((e) => this.physics.add(w.get(e, RigidBody).body));
    w.query(RigidBody).onExit((e) => this.physics.remove(w.get(e, RigidBody).body));

    const lifetimes = w.query(Lifetime);
    w.addSystem(
      (world, dt) => {
        lifetimes.each((e) => {
          const l = world.get(e, Lifetime);
          l.remaining -= dt;
          if (l.remaining <= 0) world.destroy(e);
        });
      },
      { phase: 'fixed', order: -1000 },
    );

    // Synchronisation corps physique → objet, interpolée.
    const synced = w.query(Renderable, RigidBody);
    w.addSystem(
      () => {
        const alpha = this.engine?.time.alpha ?? 1;
        synced.each((e) => {
          const body = w.get(e, RigidBody).body;
          if (body.type === 'static') return;
          body.interpolate(alpha, w.get(e, Renderable).object.position);
        });
      },
      { phase: 'late', order: 1000 },
    );
  }

  /** @internal appelé par l'Engine à chaque pas fixe. */
  _fixedStep(dt: number): void {
    this.fixedUpdate?.(dt);
    this.world.run('fixed', dt);
    if (this.physicsEnabled) this.physics.step(dt);
  }

  /** @internal appelé par l'Engine à chaque frame. */
  _frame(dt: number, alpha: number): void {
    this.world.run('update', dt);
    this.update?.(dt, alpha);
    for (const u of this.updatables) u.update(dt);
    this.world.run('late', dt);
  }
}
