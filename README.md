# FORGE

Moteur de jeu 3D pour navigateur, écrit en TypeScript et bâti sur [Three.js](https://threejs.org).
Il sert de base commune à mes jeux 3D : on écrit le gameplay, le moteur s'occupe du reste
(boucle, scènes, entrées, physique, rendu, audio, sauvegardes, debug).

**Démo jouable :** `npm run dev`, ou la version GitHub Pages du dépôt.

---

## Fonctionnalités

| Module | Contenu |
|---|---|
| **Cœur** | Boucle à pas fixe 60 Hz + interpolation (fluide à 144 Hz), `timeScale` (ralenti / pause), bus d'évènements typé, pools d'objets, maths (`damp`, `lerpAngle`...) |
| **ECS** | Entités / composants / systèmes, stockage en *sparse sets*, requêtes en cache (`all` / `none`), phases `fixed` / `update` / `late`, destruction différée sans risque |
| **Scènes** | Cycle de vie `preload → init → enter → exit → dispose`, chargement avec barre de progression, fondu enchaîné, `restart()` |
| **Entrées** | Actions et axes remappables, clavier (AZERTY géré automatiquement, `keyLabel()` affiche la vraie touche), souris + pointer lock, manette, `consume()` sûr en pas fixe, champs texte ignorés |
| **Ressources** | glTF (+ Draco), textures, sons, JSON ; cache, dédoublonnage, `instantiate()` compatible squelettes animés |
| **Audio** | Bus master / music / sfx / ui, sons 3D avec pool de voix, musique en fondu enchaîné, sons synthétisés par code |
| **Physique** | Maison, sans dépendance : sphère, capsule, boîte, terrain (heightfield), maillage (trimesh) ; rebond, frottement, mise en veille, couches de collision, triggers, raycast, requêtes de chevauchement |
| **Personnage** | Contrôleur FPS / 3e personne : glissement le long des murs, pentes, marches, collage au sol, saut avec *coyote time*, poussée des objets |
| **Rendu** | Qualité *low → ultra* modifiable à chaud, résolution dynamique, soleil dont les ombres suivent le joueur, instancing, LOD, précompilation des shaders |
| **Post-process** | Bloom, look PS1 (pixels + couleurs 15 bits + tramage), étalonnage (vignette, grain, aberration chromatique...), FXAA, contour de sélection ; désactivé = rendu direct, zéro coût |
| **Styles** | Tremblement de sommets PS1, contours cartoon par coque inversée, traînées lumineuses (`Trail`) pour les lames et projectiles |
| **IA** | Machine à états (`StateMachine`), grille de navigation + A* avec chemins lissés (`NavGrid`), construite à partir de la physique |
| **Caméra** | `ThirdPersonCamera` : orbite souris/stick, zoom, suivi lissé, anti-traversée des murs, secousses |
| **Outils** | Panneau de debug F3 (stats + réglages en direct), sauvegardes versionnées avec migrations, aléatoire à graine, bruit Simplex / fBm / ridged / warp, terrain procédural, particules |

Taille : ~90 Ko minifié, ~31 Ko gzip (hors Three.js).

---

## Démarrage

```bash
npm install
npm run dev        # démo sur http://localhost:5173
npm test           # tests unitaires (ECS, physique, boucle, bruit, sauvegarde)
npm run typecheck
npm run build      # bibliothèque → dist/
npm run build:demo # démo statique → dist-demo/
```

### Utiliser FORGE dans un nouveau jeu

```bash
npm create vite@latest mon-jeu -- --template vanilla-ts
cd mon-jeu
npm install three github:Vanitas-B-MC/forge
npm install -D @types/three
```

Le dépôt est compilé automatiquement à l'installation (script `prepare`).
Pour modifier le moteur et un jeu en même temps : `npm link` dans `forge/`, puis `npm link forge-engine` dans le jeu.

Pour GitHub Pages, mettre `base: './'` dans le `vite.config.ts` du jeu.

---

## Un jeu minimal

```ts
import { BoxGeometry, HemisphereLight, Mesh, MeshStandardMaterial, PerspectiveCamera } from 'three';
import { CharacterController, Engine, Scene, Shapes, Sun } from 'forge-engine';

class Niveau extends Scene {
  private joueur!: CharacterController;

  override init() {
    this.camera = new PerspectiveCamera(75, 1, 0.1, 500);
    this.setBackground(0x87b5e0);
    this.add(new HemisphereLight(0xffffff, 0x444422, 1));
    new Sun(this.root);

    // Sol : un mesh + un collider
    const sol = new Mesh(new BoxGeometry(100, 1, 100), new MeshStandardMaterial({ color: 0x55aa55 }));
    sol.position.y = -0.5;
    sol.receiveShadow = true;
    this.add(sol);
    this.physics.add({ type: 'static', shape: Shapes.box(50, 0.5, 50), position: { x: 0, y: -0.5, z: 0 } });

    // Une caisse = une entité (mesh + corps physique synchronisés automatiquement)
    this.spawn({
      object: new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: 0xaa7744 })),
      body: { shape: Shapes.box(0.5, 0.5, 0.5), position: { x: 3, y: 5, z: -3 } },
    });

    this.joueur = new CharacterController(this.physics, { position: { x: 0, y: 2, z: 0 } });
    this.input
      .bind('sauter', ['Space', 'Pad:A'])
      .bindAxis('x', { negative: ['KeyA'], positive: ['KeyD'], padAxis: 0 })
      .bindAxis('z', { negative: ['KeyS'], positive: ['KeyW'], padAxis: 1, invertPad: true });
  }

  // Gameplay : 60 fois par seconde, quel que soit l'écran
  override fixedUpdate(dt: number) {
    const v = this.input.vector('x', 'z');
    this.joueur.move({ x: v.x * 6, z: -v.y * 6 }, dt, this.input.consume('sauter'));
  }

  // Affichage : chaque frame, avec interpolation
  override update(dt: number, alpha: number) {
    const oeil = this.joueur.interpolatedEye(alpha);
    this.camera.position.set(oeil.x, oeil.y + 3, oeil.z + 8);
    this.camera.lookAt(oeil.x, oeil.y, oeil.z);
  }
}

const engine = new Engine({ container: '#app', quality: 'high' });
engine.scenes.register('niveau', () => new Niveau());
await engine.scenes.go('niveau');
engine.start();
```

> Les méthodes de cycle de vie s'écrivent avec `override` (le tsconfig strict l'exige).
> Le clavier utilise la position physique des touches : `KeyW` = **Z** sur un AZERTY, donc « WASD » = « ZQSD ».

---

## Les concepts en bref

### Boucle et temps

- `fixedUpdate(dt)` : 60 Hz fixes. Déplacements, physique, IA, règles du jeu.
- `update(dt, alpha)` : une fois par frame. Caméra, animations, effets, interface.
- `this.time.timeScale = 0.3` : ralenti ; `0` : gameplay figé.
- `engine.pause()` / `resume()` : le rendu continue, la logique s'arrête (menu pause).
- Lire `input.justPressed()` dans `update`, et `input.consume()` dans `fixedUpdate`.

### ECS

```ts
const Vie = defineComponent('Vie', () => ({ pv: 100, max: 100 }));
const Ennemi = defineTag('Ennemi');

const ennemis = this.world.query({ all: [Vie, Ennemi] });
this.world.addSystem((w, dt) => {
  ennemis.each((e) => {
    if (w.get(e, Vie).pv <= 0) w.destroy(e); // sûr pendant l'itération
  });
}, { phase: 'fixed' });
```

Composants fournis : `Renderable` (objet affiché), `RigidBody` (corps physique, position synchronisée et interpolée),
`Lifetime` (destruction automatique). `scene.spawn({ object, body, lifetime })` crée les trois en une ligne.

### Physique

```ts
import { Layers, Shapes } from 'forge-engine';

this.physics.add({ type: 'static', shape: Shapes.heightfield(terrain.heightfield) });
const balle = this.physics.add({ shape: Shapes.sphere(0.2), position, velocity, layer: Layers.Projectile, restitution: 0.6 });

const hit = this.physics.raycast(origine, direction, 100, { ignore: joueur.body, mask: Layers.Enemy });
const proches = this.physics.overlapSphere(explosion, 5);

this.physics.events.on('contactBegin', ({ a, b, speed }) => { /* son d'impact */ });
this.physics.events.on('triggerEnter', ({ trigger, other }) => { /* zone atteinte */ });

addStaticMesh(this.physics, niveauGltf); // tout un niveau importé devient collidable
```

Types de corps : `static` (décor), `dynamic` (soumis à la gravité), `kinematic` (piloté par le code, via sa vitesse
ou `body.moveKinematic(position)`). Couches : `layer` (ce que je suis) et `mask` (ce que je touche).

### Rendu et post-process

```ts
engine.renderer.setQuality('medium');                // ou { shadows: false, maxPixelRatio: 1 }
const fx = this.postfx;
fx.bloom.enabled = true;                              // bioluminescence, néons
fx.retro.enabled = true; fx.retro.pixelSize = 4;      // look PS1
fx.grade.enabled = true; fx.grade.vignette = 0.6; fx.grade.grain = 0.08;
fx.setHighlight([objetVise], 0xffcc00);

applyPS1StyleDeep(modele);                            // sommets qui tremblent
addOutline(modele, { color: 0x222222, thickness: 0.03 }); // contour cartoon

const arbres = new InstancedGroup(geo, mat, 5000, { castShadow: true }); // 1 draw call

const trainee = new Trail({ color: 0xffd27a, lifetime: 0.18 }); // traînée de lame
this.add(trainee.mesh);
trainee.update(dt, baseLame, pointeLame, enAttaque);
```

### Outils

```ts
const rng = new Random('graine-du-niveau');           // même graine = même monde
const bruit = new Noise('graine');
const terrain = createTerrain({ width: 200, depth: 200, segmentsX: 128, segmentsZ: 128,
  height: (x, z) => bruit.fbm2(x * 0.01, z * 0.01) * 15 });

const saves = new SaveSystem({ key: 'mon-jeu', version: 1, defaults: () => ({ niveau: 1 }) });
saves.autosave(() => etat, 30);

const etincelles = this.track(new ParticleSystem(2000, { additive: true }));
this.add(etincelles.points);
etincelles.burst({ count: 30, position: impact, colorStart: 0xffcc66, colorEnd: 0xff2200 });

const nav = new NavGrid({ minX: -150, minZ: -150, width: 300, depth: 300, cellSize: 2 })
  .buildFromPhysics(this.physics, { radius: 0.5, height: 1.8, groundY: terrain.heightAt });
const chemin = nav.findPath(ennemi.position, joueur.position); // [{x, z}, ...] ou null

const camera = new ThirdPersonCamera(this.camera, this.physics, { distance: 6, shoulder: 0.5 });
camera.rotate(input.mouseDelta.x, input.mouseDelta.y);
camera.update(joueur.interpolatedEye(alpha), dt, joueur.body);

this.debugFolder('Joueur').slider('Vitesse', reglages, 'vitesse', 1, 20).watch('PV', () => pv);
```

---

## Structure

```
src/
  core/      Engine, Loop, EventBus, Pool, StateMachine, math
  ecs/       World (entités, requêtes, systèmes), composants intégrés
  scene/     Scene, SceneManager
  input/     Input (actions, axes, manette, pointer lock)
  assets/    Assets (chargement, cache, dispose)
  audio/     AudioSystem (bus, 3D, musique)
  physics/   vec, shapes, collide, Body, PhysicsWorld, CharacterController  ← sans Three.js
  render/    Renderer, PostFX, shaders, Quality, materials, Instancing, Sun, physicsBridge
  tools/     Debug, Save, Random/Noise, Terrain, Particles, NavGrid, ThirdPersonCamera
demo/        jeu de démonstration (terrain, forêt, caisses, tir, PS1, bloom...)
tests/       tests unitaires (node:test)
```

La physique ne dépend pas de Three.js : elle est testée sous Node et pourrait servir côté serveur (multijoueur).

---

## Performances : les bons réflexes

- Beaucoup d'objets identiques → `InstancedGroup` (un seul appel de dessin).
- Objets créés / détruits souvent (balles, effets) → `Pool`, et partager géométries et matériaux.
- Projectiles très rapides → `raycast` plutôt qu'un corps physique (pas de traversée des murs).
- Décor statique → corps `static`, jamais déplacés.
- Surveiller F3 (la souris y est libérée, F3 à nouveau pour reprendre) : *draw calls*, triangles, temps logique / rendu.
- Sur PC modeste : `quality: detectQuality()` + résolution dynamique (activée par défaut sauf en *ultra*).

## Limites connues (v0.1)

- **Physique arcade** : les corps ne tournent pas (pas de dynamique angulaire), les boîtes restent alignées sur les axes,
  les capsules sont verticales. C'est adapté aux personnages, projectiles, caisses et décors ; pour des objets qui roulent
  ou basculent de façon réaliste, il faudra brancher Rapier derrière la même API.
- Une boîte dynamique contre un trimesh est approchée par une capsule.
- Les plateformes déplacées avec `moveKinematic` ne transportent pas encore les objets posés dessus.
- Les contours `addOutline` ne suivent pas les maillages animés par squelette (utiliser `postfx.setHighlight`).

## Licence

MIT
