import {
  BoxGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  HemisphereLight,
  IcosahedronGeometry,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  SphereGeometry,
  TorusGeometry,
  Vector3,
  type Material,
} from 'three';
import {
  CharacterController,
  Engine,
  Layers,
  Noise,
  ParticleSystem,
  Random,
  Renderable,
  SaveSystem,
  Scene,
  Shapes,
  Sun,
  InstancedGroup,
  addOutline,
  applyPS1Style,
  clamp,
  createTerrain,
  damp,
  detectQuality,
  removeOutline,
  removePS1Style,
  type Body,
  type Entity,
} from 'forge';

interface SaveData {
  position: { x: number; y: number; z: number };
  yaw: number;
  shots: number;
}

const $ = (id: string) => document.getElementById(id)!;

class DemoScene extends Scene {
  private player!: CharacterController;
  private yaw = 0;
  private pitch = 0;
  private sun!: Sun;
  private sparks!: ParticleSystem;
  private crates: Entity[] = [];
  private crateMaterial = new MeshStandardMaterial({ color: 0xc9874a, roughness: 0.8 });
  private ballMaterial = new MeshStandardMaterial({ color: 0xffffff, emissive: 0x66ccff, emissiveIntensity: 2 });
  private ballGeometry = new SphereGeometry(0.18, 16, 12);
  private materials: Material[] = [];
  private ps1 = false;
  private outlines = false;
  private shots = 0;
  private bob = 0;
  private saves = new SaveSystem<SaveData>({
    key: 'forge-demo',
    version: 1,
    defaults: () => ({ position: { x: 0, y: 20, z: 0 }, yaw: 0, shots: 0 }),
  });

  override init(): void {
    const cam = new PerspectiveCamera(75, 1, 0.1, 600);
    this.camera = cam;
    this.setBackground(0x9cc6e8);
    this.setFog(0x9cc6e8, 60, 260);

    // ---------- Lumières
    this.add(new HemisphereLight(0xcfe7ff, 0x3b4a2a, 1.1));
    this.sun = new Sun(this.root, {
      intensity: 2.6,
      direction: { x: 0.6, y: 1, z: 0.35 },
      shadowRadius: 45,
      shadowMapSize: this.renderer.shadowMapSize,
    });

    // ---------- Terrain procédural + collisions exactes
    const noise = new Noise('forge');
    const terrain = createTerrain({
      width: 320, depth: 320, segmentsX: 160, segmentsZ: 160,
      height: (x, z) => {
        const d = Math.hypot(x, z);
        const plateau = Math.min(1, d / 40); // zone de départ plutôt plate
        return noise.fbm2(x * 0.008, z * 0.008, { octaves: 5 }) * 22 * plateau + noise.ridged2(x * 0.004, z * 0.004) * 18 * plateau;
      },
      color: (h, slope) => {
        if (slope > 0.35) return 0x7d7468;
        if (h > 22) return 0xf2f4f7;
        if (h < -6) return 0xc9b77c;
        return new Color(0x5b8c3e).lerp(new Color(0x8bb35a), clamp((h + 6) / 25, 0, 1));
      },
      flatShading: true,
    });
    this.add(terrain.mesh);
    this.materials.push(terrain.mesh.material as Material);
    this.physics.add({ type: 'static', shape: Shapes.heightfield(terrain.heightfield) });

    // ---------- Forêt instanciée (2 draw calls pour des centaines d'arbres) + colliders
    const rng = new Random('arbres');
    const trunkMat = new MeshStandardMaterial({ color: 0x6b4a2f, flatShading: true });
    const leafMat = new MeshStandardMaterial({ color: 0x2f6b35, flatShading: true });
    this.materials.push(trunkMat, leafMat);
    const trunks = new InstancedGroup(new CylinderGeometry(0.25, 0.35, 3, 6), trunkMat, 600, { castShadow: true });
    const leaves = new InstancedGroup(new ConeGeometry(1.8, 4.5, 7), leafMat, 600, { castShadow: true });
    this.add(trunks.mesh);
    this.add(leaves.mesh);
    for (let i = 0; i < 500; i++) {
      const p = rng.inCircle(150);
      if (Math.hypot(p.x, p.y) < 18) continue;
      const y = terrain.heightAt(p.x, p.y);
      if (Number.isNaN(y) || y > 20 || y < -5) continue;
      const s = rng.range(0.8, 1.5);
      const rot = { x: 0, y: rng.range(0, Math.PI * 2), z: 0 };
      trunks.add({ position: { x: p.x, y: y + 1.5 * s, z: p.y }, rotation: rot, scale: s });
      leaves.add({ position: { x: p.x, y: y + 4.6 * s, z: p.y }, rotation: rot, scale: s }, new Color(0x2f6b35).offsetHSL(rng.range(-0.03, 0.03), 0, rng.range(-0.06, 0.06)));
      this.physics.add({ type: 'static', shape: Shapes.capsule(0.35 * s, 3 * s), position: { x: p.x, y: y + 1.5 * s, z: p.y } });
    }

    // ---------- Pile de caisses (entités ECS : mesh + corps dynamique)
    const crateGeo = new BoxGeometry(1, 1, 1);
    const base = terrain.heightAt(6, -6);
    for (let layer = 0; layer < 4; layer++) {
      for (let i = 0; i < 4 - layer; i++) {
        const mesh = new Mesh(crateGeo, this.crateMaterial);
        mesh.castShadow = mesh.receiveShadow = true;
        const e = this.spawn({
          object: mesh,
          body: { shape: Shapes.box(0.5, 0.5, 0.5), position: { x: 4.5 + i * 1.02 + layer * 0.51, y: base + 0.5 + layer * 1.01, z: -6 }, mass: 2, friction: 0.7 },
        });
        this.crates.push(e);
      }
    }

    // ---------- Orbes lumineuses (pour le bloom) + zone trigger
    const orbMat = new MeshStandardMaterial({ color: 0x000000, emissive: 0xff7a3d, emissiveIntensity: 4 });
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const x = Math.cos(a) * 12, z = Math.sin(a) * 12 + 14;
      const orb = new Mesh(new IcosahedronGeometry(0.4, 1), orbMat);
      orb.position.set(x, terrain.heightAt(x, z) + 1.6, z);
      this.add(orb);
    }
    const ringY = terrain.heightAt(0, 14);
    const ring = new Mesh(new TorusGeometry(3, 0.08, 8, 48), new MeshStandardMaterial({ color: 0x000000, emissive: 0x63f5ff, emissiveIntensity: 3 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, ringY + 0.15, 14);
    this.add(ring);
    const zone = this.physics.add({ type: 'static', isTrigger: true, shape: Shapes.box(3, 2, 3), position: { x: 0, y: ringY + 2, z: 14 } });

    // ---------- Joueur
    const save = this.saves.load();
    const start = this.saves.exists() ? save.position : { x: 0, y: terrain.heightAt(0, 0) + 2, z: 0 };
    this.player = new CharacterController(this.physics, { position: start, stepHeight: 0.4, jumpSpeed: 8.5 });
    this.yaw = save.yaw;
    this.shots = save.shots;

    // ---------- Particules
    this.sparks = this.track(new ParticleSystem(4000, { additive: true }));
    this.add(this.sparks.points);

    // ---------- Évènements physiques : sons + particules + zone
    this.audio.synthesize('pop', 0.18, (t) => Math.sin(2 * Math.PI * (220 - t * 600) * t) * Math.exp(-t * 28) * 0.9);
    this.audio.synthesize('chime', 0.9, (t) => (Math.sin(2 * Math.PI * 660 * t) + 0.5 * Math.sin(2 * Math.PI * 990 * t)) * Math.exp(-t * 4) * 0.4);
    this.physics.events.on('contactBegin', ({ a, b, speed }) => {
      if (speed < 2) return;
      const ball = [a, b].find((x) => x.layer === Layers.Projectile);
      if (!ball) return;
      this.audio.play3D('pop', ball.position, { volume: clamp(speed / 20, 0.1, 1), pitchVariance: 0.15 });
      this.sparks.burst({ count: 18, position: ball.position, speed: [1, 4], life: [0.3, 0.7], size: [0.05, 0.12], colorStart: 0xbfe9ff, colorEnd: 0x2266ff, gravity: 0.6 });
    });
    this.physics.events.on('triggerEnter', ({ trigger, other }) => {
      if (trigger === zone && other === this.player.body) {
        this.toast('Zone atteinte ✦');
        this.audio.play('chime', { bus: 'ui' });
        this.sparks.burst({ count: 120, position: { x: 0, y: ringY + 0.5, z: 14 }, direction: { x: 0, y: 1, z: 0 }, spread: 0.6, speed: [3, 7], life: [0.8, 1.6], colorStart: 0x9ff8ff, colorEnd: 0x2050ff, gravity: 0.4 });
      }
    });

    // ---------- Entrées
    this.input
      .bind('jump', ['Space', 'Pad:A'])
      .bind('sprint', ['ShiftLeft', 'Pad:LS'])
      .bind('shoot', ['Mouse0', 'Pad:RT'])
      .bind('push', ['KeyE', 'Pad:X'])
      .bind('pause', ['Escape', 'Pad:Start'])
      .bindAxis('moveX', { negative: ['KeyA', 'ArrowLeft'], positive: ['KeyD', 'ArrowRight'], padAxis: 0 })
      .bindAxis('moveZ', { negative: ['KeyS', 'ArrowDown'], positive: ['KeyW', 'ArrowUp'], padAxis: 1, invertPad: true })
      .bindAxis('lookX', { padAxis: 2 })
      .bindAxis('lookY', { padAxis: 3 });

    // ---------- Panneau de debug : réglages de la démo
    this
      .debugFolder('Démo')
      .slider('Vitesse de marche', this, 'walkSpeed', 2, 15, 0.5)
      .slider('Saut', this.player, 'jumpSpeed', 4, 20, 0.5)
      .toggle('Mode PS1', () => this.ps1, (v) => this.setPS1(v))
      .button('Remettre les caisses', () => this.engine.scenes.restart())
      .watch('Position', () => {
        const p = this.player.position;
        return `${p.x.toFixed(1)}, ${p.y.toFixed(1)}, ${p.z.toFixed(1)}`;
      })
      .watch('Au sol', () => (this.player.grounded ? 'oui' : 'non'))
      .watch('Tirs', () => this.shots);
  }

  walkSpeed = 6;

  override enter(): void {
    this.placeCamera(1);
    const menu = $('menu');
    menu.onclick = () => {
      this.input.lockPointer();
      void this.audio.resume();
    };
    document.addEventListener('pointerlockchange', this.onLockChange);
    this.onLockChange();
  }

  override exit(): void {
    document.removeEventListener('pointerlockchange', this.onLockChange);
  }

  private onLockChange = () => {
    const locked = this.input.pointerLocked;
    // Souris libérée par le panneau F3 : le jeu continue, on règle en direct.
    if (!locked && this.engine.debug.visible) return;
    $('menu').classList.toggle('hidden', locked);
    if (locked) this.engine.resume();
    else this.engine.pause();
  };

  // ------------------------------------------------------------------ Gameplay (60 Hz fixe)

  override fixedUpdate(dt: number): void {
    const move = this.input.vector('moveX', 'moveZ');
    const speed = this.walkSpeed * (this.input.pressed('sprint') ? 1.7 : 1);
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);
    // Avant = -Z de la caméra tournée de `yaw`.
    const wish = {
      x: (move.x * cos - move.y * sin) * speed,
      z: (-move.x * sin - move.y * cos) * speed,
    };
    this.player.move(wish, dt, this.input.consume('jump'));

    if (this.player.position.y < -60) this.player.teleport({ x: 0, y: 30, z: 0 });
    if (this.player.justLanded && this.player.landingSpeed > 6) {
      this.sparks.burst({ count: 14, position: this.player.feet, direction: { x: 0, y: 1, z: 0 }, spread: 1.6, speed: [1, 2.5], life: [0.3, 0.6], size: [0.06, 0.14], colorStart: 0xd8cbb0, colorEnd: 0x8a7d66, gravity: 0.3 });
    }

    if (this.input.consume('shoot') && this.input.pointerLocked) this.shoot();
  }

  private forward(out = new Vector3()): Vector3 {
    return out.set(0, 0, -1).applyQuaternion((this.camera as PerspectiveCamera).quaternion);
  }

  private shoot(): void {
    const cam = this.camera as PerspectiveCamera;
    const dir = this.forward();
    const origin = cam.position.clone().addScaledVector(dir, 0.6);
    const mesh = new Mesh(this.ballGeometry, this.ballMaterial);
    mesh.castShadow = true;
    this.spawn({
      object: mesh,
      lifetime: 6,
      body: {
        shape: Shapes.sphere(0.18),
        position: origin,
        velocity: dir.multiplyScalar(32),
        mass: 0.4,
        restitution: 0.5,
        layer: Layers.Projectile,
        mask: Layers.All & ~Layers.Player & ~Layers.Projectile,
      },
    });
    this.shots++;
  }

  // ------------------------------------------------------------------ Chaque frame

  override update(dt: number, alpha: number): void {
    const input = this.input;
    if (input.justPressed('pause') && input.pointerLocked) input.unlockPointer();
    if (dt === 0) return; // en pause

    // Regard : souris + stick droit.
    // La souris ne tourne la caméra que si elle est verrouillée (pas en réglant le panneau F3).
    const mouse = input.pointerLocked ? 0.0022 : 0;
    this.yaw -= input.mouseDelta.x * mouse + input.axis('lookX') * 2.5 * dt;
    this.pitch -= input.mouseDelta.y * mouse + input.axis('lookY') * 2 * dt;
    this.pitch = clamp(this.pitch, -1.5, 1.5);

    const cam = this.camera as PerspectiveCamera;
    const speed = Math.hypot(this.player.velocity.x, this.player.velocity.z);
    if (this.player.grounded) this.bob += dt * speed * 1.6;
    this.placeCamera(alpha, Math.sin(this.bob) * 0.04 * clamp(speed / 6, 0, 1));
    const targetFov = input.pressed('sprint') && speed > 7 ? 82 : 75;
    cam.fov = damp(cam.fov, targetFov, 8, dt);
    cam.updateProjectionMatrix();

    // Objet visé : contour de sélection + poussée avec E.
    const hit = this.physics.raycast(cam.position, this.forward(), 6, { ignore: this.player.body });
    const target = hit && hit.body.type === 'dynamic' ? this.meshOf(hit.body) : null;
    this.postfx.setHighlight(target ? [target] : [], 0xffd166);
    if (target && hit && input.justPressed('push')) {
      hit.body.applyImpulse(this.forward().multiplyScalar(12));
    }

    // Raccourcis
    if (input.justPressed('Digit1')) this.setPS1(!this.ps1);
    if (input.justPressed('Digit2')) {
      this.postfx.bloom.enabled = !this.postfx.bloom.enabled;
      this.toast(`Bloom ${this.postfx.bloom.enabled ? 'activé' : 'désactivé'}`);
    }
    if (input.justPressed('Digit3')) this.toggleOutlines();
    if (input.justPressed('KeyP')) {
      const p = this.player.position;
      this.saves.save('auto', { position: { x: p.x, y: p.y, z: p.z }, yaw: this.yaw, shots: this.shots });
      this.toast('Partie sauvegardée');
    }
    if (input.justPressed('KeyL') && this.saves.exists()) {
      const s = this.saves.load();
      this.player.teleport(s.position);
      this.yaw = s.yaw;
      this.shots = s.shots;
      this.toast('Partie chargée');
    }
  }

  /** Caméra aux yeux du joueur (position interpolée → mouvement fluide à tout framerate). */
  private placeCamera(alpha: number, bobY = 0): Vector3 {
    const cam = this.camera as PerspectiveCamera;
    const eye = this.player.interpolatedEye(alpha);
    cam.position.set(eye.x, eye.y + bobY, eye.z);
    cam.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    this.sun?.follow(eye);
    return cam.position;
  }

  /** Retrouve le mesh d'un corps créé par `spawn` (userData = entité). */
  private meshOf(body: Body): Mesh | null {
    const e = body.userData as Entity | undefined;
    if (typeof e !== 'number' || !this.world.isAlive(e)) return null;
    return (this.world.tryGet(e, Renderable)?.object as Mesh | undefined) ?? null;
  }

  private setPS1(on: boolean): void {
    this.ps1 = on;
    const fx = this.postfx;
    fx.retro.enabled = on;
    fx.grade.enabled = on;
    fx.grade.vignette = 0.55;
    fx.grade.grain = 0.05;
    fx.grade.saturation = 0.85;
    this.renderer.setQuality({ maxPixelRatio: on ? 1 : 1.5 });
    for (const m of [...this.materials, this.crateMaterial, this.ballMaterial]) {
      if (on) applyPS1Style(m, 140);
      else removePS1Style(m);
    }
    if (on) {
      this.setFog(0x50555e, 8, 70);
      this.setBackground(0x50555e);
    } else {
      this.setFog(0x9cc6e8, 60, 260);
      this.setBackground(0x9cc6e8);
    }
    this.toast(on ? 'Mode PS1' : 'Mode normal');
  }

  private toggleOutlines(): void {
    this.outlines = !this.outlines;
    for (const e of this.crates) {
      const mesh = this.world.tryGet(e, Renderable)?.object;
      if (!mesh) continue;
      if (this.outlines) addOutline(mesh, { thickness: 0.04 });
      else removeOutline(mesh);
    }
    this.toast(`Contours ${this.outlines ? 'activés' : 'désactivés'}`);
  }

  private toastTimer = 0;
  private toast(text: string): void {
    const el = $('toast');
    el.textContent = text;
    el.style.opacity = '1';
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (el.style.opacity = '0'), 1600);
  }
}

// ---------------------------------------------------------------------- Démarrage

const engine = new Engine({ container: '#app', quality: detectQuality() });
engine.scenes.register('demo', () => new DemoScene());
await engine.scenes.go('demo');
engine.start();

// Accès depuis la console du navigateur pour expérimenter.
(window as unknown as { engine: Engine }).engine = engine;
