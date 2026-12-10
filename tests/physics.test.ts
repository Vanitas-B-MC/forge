import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Body,
  CharacterController,
  Heightfield,
  Layers,
  PhysicsWorld,
  Shapes,
  TriMesh,
} from '../src/physics/index';

const DT = 1 / 60;
const run = (w: PhysicsWorld, seconds: number, each?: () => void) => {
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    each?.();
    w.step(DT);
  }
};

const flatGround = (w: PhysicsWorld) =>
  w.add({ type: 'static', shape: Shapes.box(50, 0.5, 50), position: { x: 0, y: -0.5, z: 0 } });

test('une sphère tombe et se pose sur une boîte statique', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const ball = w.add({ shape: Shapes.sphere(0.5), position: { x: 0, y: 5, z: 0 } });
  run(w, 3);
  assert.ok(Math.abs(ball.position.y - 0.5) < 0.02, `y=${ball.position.y}`);
  assert.ok(ball.onGround || ball.sleeping);
});

test('une boîte dynamique s’endort au repos et se réveille si on la pousse', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const box = w.add({ shape: Shapes.box(0.5, 0.5, 0.5), position: { x: 0, y: 2, z: 0 } });
  run(w, 3);
  assert.equal(box.sleeping, true);
  assert.ok(Math.abs(box.position.y - 0.5) < 0.02);
  box.applyImpulse({ x: 5, y: 0, z: 0 });
  assert.equal(box.sleeping, false);
  run(w, 0.2);
  assert.ok(box.position.x > 0.1);
});

test('empilement de boîtes stable', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const boxes = [0, 1, 2, 3].map((i) => w.add({ shape: Shapes.box(0.5, 0.5, 0.5), position: { x: 0, y: 0.5 + i * 1.05, z: 0 } }));
  run(w, 4);
  boxes.forEach((b, i) => {
    assert.ok(Math.abs(b.position.y - (0.5 + i)) < 0.08, `boîte ${i} y=${b.position.y}`);
    assert.ok(Math.abs(b.position.x) < 0.05);
  });
});

test('rebond (restitution)', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const ball = w.add({ shape: Shapes.sphere(0.5), position: { x: 0, y: 5, z: 0 }, restitution: 0.8 });
  let maxAfterBounce = 0;
  let bounced = false;
  run(w, 2.5, () => {
    if (ball.velocity.y > 0) bounced = true;
    if (bounced) maxAfterBounce = Math.max(maxAfterBounce, ball.position.y);
  });
  assert.ok(bounced);
  assert.ok(maxAfterBounce > 2, `hauteur après rebond ${maxAfterBounce}`);
});

test('collisions sphère / sphère dynamiques', () => {
  const w = new PhysicsWorld({ gravity: { x: 0, y: 0, z: 0 } });
  const a = w.add({ shape: Shapes.sphere(0.5), position: { x: -2, y: 0, z: 0 }, velocity: { x: 5, y: 0, z: 0 }, canSleep: false });
  const b = w.add({ shape: Shapes.sphere(0.5), position: { x: 2, y: 0, z: 0 }, velocity: { x: -5, y: 0, z: 0 }, canSleep: false });
  run(w, 1);
  assert.ok(a.position.x < b.position.x - 0.99, `a=${a.position.x} b=${b.position.x}`);
  assert.ok(a.velocity.x <= 0.01 && b.velocity.x >= -0.01);
});

test('raycast : boîte, sphère, capsule, masque et ignore', () => {
  const w = new PhysicsWorld();
  const box = w.add({ type: 'static', shape: Shapes.box(1, 1, 1), position: { x: 10, y: 0, z: 0 } });
  const sphere = w.add({ type: 'static', shape: Shapes.sphere(1), position: { x: 5, y: 0, z: 0 }, layer: Layers.Enemy });
  const cap = w.add({ type: 'static', shape: Shapes.capsule(0.5, 2), position: { x: 0, y: 0, z: 5 } });

  let hit = w.raycast({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 100);
  assert.equal(hit?.body, sphere);
  assert.ok(Math.abs(hit!.distance - 4) < 1e-6);
  assert.ok(Math.abs(hit!.normal.x + 1) < 1e-6);

  hit = w.raycast({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 100, { mask: Layers.All & ~Layers.Enemy });
  assert.equal(hit?.body, box);
  assert.ok(Math.abs(hit!.distance - 9) < 1e-6);

  hit = w.raycast({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 100, { ignore: sphere });
  assert.equal(hit?.body, box);

  hit = w.raycast({ x: 0, y: 0.3, z: 0 }, { x: 0, y: 0, z: 1 }, 100);
  assert.equal(hit?.body, cap);
  assert.ok(Math.abs(hit!.distance - 4.5) < 1e-6, `d=${hit!.distance}`);

  assert.equal(w.raycast({ x: 0, y: 50, z: 0 }, { x: 0, y: 1, z: 0 }, 100), null);
  assert.equal(w.raycast({ x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 3.5), null);
});

const makeField = (fn: (x: number, z: number) => number, n = 33, cell = 1) => {
  const h = new Float32Array(n * n);
  const origin = -((n - 1) * cell) / 2;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) h[r * n + c] = fn(origin + c * cell, origin + r * cell);
  return new Heightfield(h, n, n, cell);
};

test('heightfield : échantillonnage, raycast et sphère posée', () => {
  const field = makeField((x) => x * 0.5); // pente sur X
  assert.ok(Math.abs(field.sample(2, 3) - 1) < 1e-6);
  const w = new PhysicsWorld();
  w.add({ type: 'static', shape: Shapes.heightfield(field) });
  const hit = w.raycast({ x: 4, y: 20, z: 0 }, { x: 0, y: -1, z: 0 }, 100);
  assert.ok(hit && Math.abs(hit.point.y - 2) < 0.01, `y=${hit?.point.y}`);
  assert.ok(hit!.normal.y > 0.8 && hit!.normal.x < 0);

  const flat = new PhysicsWorld();
  flat.add({ type: 'static', shape: Shapes.heightfield(makeField(() => 1)) });
  const ball = flat.add({ shape: Shapes.sphere(0.5), position: { x: 0, y: 6, z: 0 } });
  run(flat, 3);
  assert.ok(Math.abs(ball.position.y - 1.5) < 0.02, `y=${ball.position.y}`);
});

/** Sol (2 triangles) + mur, en trimesh. */
const roomMesh = () => {
  const positions = new Float32Array([
    -10, 0, -10, 10, 0, -10, 10, 0, 10, -10, 0, 10, // sol
    3, 0, -10, 3, 0, 10, 3, 4, 10, 3, 4, -10, // mur x = 3
  ]);
  const indices = new Uint32Array([0, 3, 2, 0, 2, 1, 4, 5, 6, 4, 6, 7]);
  return new TriMesh(positions, indices);
};

test('trimesh : raycast et capsule qui se pose', () => {
  const w = new PhysicsWorld();
  w.add({ type: 'static', shape: Shapes.trimesh(roomMesh()) });
  let hit = w.raycast({ x: 0, y: 1, z: 0 }, { x: 1, y: 0, z: 0 }, 50);
  assert.ok(hit && Math.abs(hit.distance - 3) < 1e-5 && hit.normal.x < -0.99);
  hit = w.raycast({ x: -5, y: 10, z: 2 }, { x: 0, y: -1, z: 0 }, 50);
  assert.ok(hit && Math.abs(hit.point.y) < 1e-5 && hit.normal.y > 0.99);

  const cap = w.add({ shape: Shapes.capsule(0.4, 1.8), position: { x: 0, y: 4, z: 0 } });
  run(w, 2);
  assert.ok(Math.abs(cap.position.y - 0.9) < 0.03, `y=${cap.position.y}`);
});

test('trigger : enter / exit', () => {
  const w = new PhysicsWorld({ gravity: { x: 0, y: 0, z: 0 } });
  const zone = w.add({ type: 'static', shape: Shapes.box(1, 1, 1), isTrigger: true });
  const ball = w.add({ shape: Shapes.sphere(0.25), position: { x: -3, y: 0, z: 0 }, velocity: { x: 3, y: 0, z: 0 }, canSleep: false, damping: 0 });
  const log: string[] = [];
  w.events.on('triggerEnter', (e) => log.push(`enter:${e.trigger === zone}:${e.other === ball}`));
  w.events.on('triggerExit', () => log.push('exit'));
  run(w, 2.5);
  assert.deepEqual(log, ['enter:true:true', 'exit']);
  assert.ok(ball.position.x > 3, 'le trigger ne bloque pas');
});

test('contactBegin avec vitesse d’impact', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  w.add({ shape: Shapes.sphere(0.5), position: { x: 0, y: 5, z: 0 } });
  const speeds: number[] = [];
  w.events.on('contactBegin', (e) => speeds.push(e.speed));
  run(w, 2);
  assert.ok(speeds.length >= 1 && speeds[0] > 5, JSON.stringify(speeds));
});

test('couches : un corps ignore une couche', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const ghost = w.add({ shape: Shapes.sphere(0.5), position: { x: 0, y: 3, z: 0 }, mask: Layers.All & ~Layers.Static });
  run(w, 1);
  assert.ok(ghost.position.y < -1, 'traverse le sol');
});

test('overlapSphere', () => {
  const w = new PhysicsWorld();
  const a = w.add({ type: 'static', shape: Shapes.box(0.5, 0.5, 0.5), position: { x: 2, y: 0, z: 0 } });
  w.add({ type: 'static', shape: Shapes.box(0.5, 0.5, 0.5), position: { x: 10, y: 0, z: 0 } });
  const found = w.overlapSphere({ x: 0, y: 0, z: 0 }, 2);
  assert.deepEqual(found, [a]);
});

// ---------------------------------------------------------------- Contrôleur de personnage

test('personnage : tombe, se pose, marche, est bloqué par un mur', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  w.add({ type: 'static', shape: Shapes.box(0.5, 2, 5), position: { x: 5, y: 2, z: 0 } });
  const c = new CharacterController(w, { position: { x: 0, y: 3, z: 0 } });
  run(w, 1.5, () => c.move({ x: 0, z: 0 }, DT));
  assert.ok(c.grounded, 'au sol');
  assert.ok(Math.abs(c.position.y - 0.9) < 0.03, `y=${c.position.y}`);
  run(w, 3, () => c.move({ x: 6, z: 0 }, DT));
  assert.ok(c.position.x < 4.5 - 0.39 && c.position.x > 4, `x=${c.position.x}`);
  assert.ok(c.grounded);
});

test('personnage : saut', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const c = new CharacterController(w, { position: { x: 0, y: 0.95, z: 0 }, jumpSpeed: 8 });
  run(w, 0.5, () => c.move({ x: 0, z: 0 }, DT));
  let maxY = 0;
  c.move({ x: 0, z: 0 }, DT, true);
  run(w, 1.5, () => {
    c.move({ x: 0, z: 0 }, DT);
    maxY = Math.max(maxY, c.position.y);
  });
  // h = v² / 2g = 64 / 40 = 1.6
  assert.ok(maxY > 0.9 + 1.4 && maxY < 0.9 + 1.8, `maxY=${maxY}`);
  assert.ok(c.grounded);
});

test('personnage : monte une marche, pas un mur', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  w.add({ type: 'static', shape: Shapes.box(4.5, 0.15, 5), position: { x: 5.5, y: 0.15, z: 0 } }); // marche de 30 cm (x de 1 à 10)
  w.add({ type: 'static', shape: Shapes.box(0.5, 1, 5), position: { x: 8, y: 0.3 + 1, z: 0 } }); // mur de 2 m sur la marche
  const c = new CharacterController(w, { position: { x: 0, y: 0.95, z: 0 }, stepHeight: 0.35 });
  run(w, 0.3, () => c.move({ x: 0, z: 0 }, DT));
  run(w, 2.5, () => c.move({ x: 5, z: 0 }, DT));
  assert.ok(c.position.y > 0.9 + 0.25, `a monté la marche, y=${c.position.y}`);
  assert.ok(c.position.x > 6.5 && c.position.x < 7.5 - 0.39, `bloqué par le mur, x=${c.position.x}`);
});

test('personnage : reste collé en descendant une pente et ne glisse pas à l’arrêt', () => {
  const w = new PhysicsWorld();
  w.add({ type: 'static', shape: Shapes.heightfield(makeField((x) => -x * 0.5, 65, 1)) }); // pente 26°
  const c = new CharacterController(w, { position: { x: -10, y: 6.5, z: 0 } });
  run(w, 1, () => c.move({ x: 0, z: 0 }, DT));
  const x0 = c.position.x;
  run(w, 1, () => c.move({ x: 0, z: 0 }, DT));
  assert.ok(Math.abs(c.position.x - x0) < 0.01, 'pas de glissade');
  let airborne = 0;
  run(w, 2, () => {
    c.move({ x: 6, z: 0 }, DT);
    if (!c.grounded) airborne++;
  });
  assert.ok(airborne <= 2, `décollages=${airborne}`);
});

test('personnage : pousse une caisse dynamique', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const crate = w.add({ shape: Shapes.box(0.4, 0.4, 0.4), position: { x: 2, y: 0.4, z: 0 }, mass: 0.5 });
  const c = new CharacterController(w, { position: { x: 0, y: 0.95, z: 0 } });
  run(w, 2, () => c.move({ x: 3, z: 0 }, DT));
  assert.ok(crate.position.x > 3, `caisse x=${crate.position.x}`);
});

test('personnage : déclenche un trigger', () => {
  const w = new PhysicsWorld();
  flatGround(w);
  const zone = w.add({ type: 'static', isTrigger: true, shape: Shapes.box(1, 2, 1), position: { x: 4, y: 1, z: 0 } });
  const c = new CharacterController(w, { position: { x: 0, y: 0.95, z: 0 } });
  let entered = false;
  w.events.on('triggerEnter', (e) => (entered ||= e.trigger === zone && e.other === c.body));
  run(w, 2, () => c.move({ x: 4, z: 0 }, DT));
  assert.ok(entered);
});

test('Body.interpolate', () => {
  const b = new Body({ shape: Shapes.sphere(1) });
  b.previousPosition.set(0, 0, 0);
  b.position.set(10, 0, 0);
  assert.deepEqual(b.interpolate(0.25, { x: 0, y: 0, z: 0 }), { x: 2.5, y: 0, z: 0 });
});
