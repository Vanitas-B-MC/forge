import { test } from 'node:test';
import assert from 'node:assert/strict';
import { StateMachine } from '../src/core/StateMachine';
import { NavGrid } from '../src/tools/NavGrid';
import { PhysicsWorld } from '../src/physics/PhysicsWorld';
import { Shapes } from '../src/physics/shapes';

test('StateMachine : enter / update / exit, temps dans l’état', () => {
  const log: string[] = [];
  const ctx = { hp: 10 };
  const fsm: StateMachine<typeof ctx, 'idle' | 'chase' | 'dead'> = new StateMachine(ctx, {
    idle: { enter: (_c, prev) => log.push(`enter idle from ${prev}`), update: () => fsm.time > 1 && fsm.go('chase') },
    chase: { enter: (_c, prev) => log.push(`enter chase from ${prev}`), exit: (_c, next) => log.push(`exit chase to ${next}`), update: (c) => c.hp <= 0 && fsm.go('dead') },
    dead: {},
  }, 'idle');
  fsm.update(0.5);
  assert.equal(fsm.current, 'idle');
  fsm.update(0.6);
  assert.equal(fsm.current, 'chase');
  assert.equal(fsm.time, 0);
  ctx.hp = 0;
  fsm.update(0.1);
  assert.ok(fsm.is('dead'));
  assert.equal(fsm.previous, 'chase');
  assert.deepEqual(log, ['enter idle from null', 'enter chase from idle', 'exit chase to dead']);
});

const length = (from: { x: number; z: number }, path: { x: number; z: number }[]) => {
  let l = 0, p = from;
  for (const q of path) { l += Math.hypot(q.x - p.x, q.z - p.z); p = q; }
  return l;
};

test('NavGrid : ligne droite quand rien ne gêne', () => {
  const nav = new NavGrid({ minX: -10, minZ: -10, width: 20, depth: 20, cellSize: 1 });
  const path = nav.findPath({ x: -8, z: -8 }, { x: 8, z: 7 });
  assert.deepEqual(path, [{ x: 8, z: 7 }]);
});

test('NavGrid : contourne un mur et le chemin est valide', () => {
  const nav = new NavGrid({ minX: 0, minZ: 0, width: 20, depth: 20, cellSize: 1 });
  nav.setArea(10, 0, 10.5, 16, false); // mur vertical avec un passage en haut (z > 16)
  const from = { x: 2, z: 2 }, to = { x: 18, z: 2 };
  const path = nav.findPath(from, to)!;
  assert.ok(path && path.length >= 2, JSON.stringify(path));
  let prev = from;
  for (const p of path) {
    assert.ok(nav.hasLineOfSight(prev, p), `segment bloqué ${JSON.stringify(prev)} → ${JSON.stringify(p)}`);
    prev = p;
  }
  assert.deepEqual(path[path.length - 1], to);
  const l = length(from, path);
  assert.ok(l > 30 && l < 38, `longueur ${l}`); // ≈ 2 × hypot(8, 15)
});

test('NavGrid : impossible si la cible est enfermée', () => {
  const nav = new NavGrid({ minX: 0, minZ: 0, width: 20, depth: 20, cellSize: 1 });
  nav.setArea(12, 0, 12.5, 20, false);
  assert.equal(nav.findPath({ x: 2, z: 2 }, { x: 18, z: 2 }), null);
});

test('NavGrid : pas de diagonale entre deux coins bloqués', () => {
  const nav = new NavGrid({ minX: 0, minZ: 0, width: 3, depth: 3, cellSize: 1 });
  nav.setWalkable(1, 0, false);
  nav.setWalkable(0, 1, false);
  assert.equal(nav.hasLineOfSight({ x: 0.5, z: 0.5 }, { x: 1.5, z: 1.5 }), false);
  nav.setWalkable(2, 1, false);
  nav.setWalkable(1, 2, false);
  assert.equal(nav.findPath({ x: 0.5, z: 0.5 }, { x: 2.5, z: 2.5 }), null);
});

test('NavGrid : construction depuis la physique', () => {
  const physics = new PhysicsWorld();
  physics.add({ type: 'static', shape: Shapes.box(50, 0.5, 50), position: { x: 0, y: -0.5, z: 0 } });
  physics.add({ type: 'static', shape: Shapes.box(1, 2, 6), position: { x: 0, y: 2, z: 0 } }); // mur
  const nav = new NavGrid({ minX: -10, minZ: -10, width: 20, depth: 20, cellSize: 1 });
  nav.buildFromPhysics(physics, { radius: 0.6, height: 1.8, groundY: () => 0 });
  assert.equal(nav.isWalkable(0, 0), false);
  assert.equal(nav.isWalkable(5, 0), true);
  assert.equal(nav.isWalkable(-1.2, 0), false, 'marge du rayon de l’agent');
  const path = nav.findPath({ x: -5, z: 0 }, { x: 5, z: 0 })!;
  assert.ok(path.length >= 2);
});

test('NavGrid : performance sur 160×160', () => {
  const nav = new NavGrid({ minX: 0, minZ: 0, width: 320, depth: 320, cellSize: 2 });
  for (let i = 0; i < 12; i++) nav.setArea(20 + i * 24, i % 2 ? 0 : 30, 22 + i * 24, i % 2 ? 290 : 320, false);
  const t0 = performance.now();
  let ok = 0;
  for (let i = 0; i < 20; i++) if (nav.findPath({ x: 5, z: 5 }, { x: 315, z: 300 })) ok++;
  const ms = (performance.now() - t0) / 20;
  assert.equal(ok, 20);
  assert.ok(ms < 40, `${ms.toFixed(1)} ms par chemin`);
});
