import { test } from 'node:test';
import assert from 'node:assert/strict';
import { World, defineComponent, defineTag } from '../src/ecs/World';
import { Loop } from '../src/core/Loop';
import { EventBus } from '../src/core/EventBus';
import { Pool } from '../src/core/Pool';
import { angleDelta, clamp, damp, remap } from '../src/core/math';
import { Noise, Random, hash2 } from '../src/tools/Random';
import { SaveSystem, type StorageLike } from '../src/tools/Save';

// ------------------------------------------------------------------ ECS

const Pos = defineComponent('Pos', () => ({ x: 0, y: 0 }));
const Vel = defineComponent('Vel', () => ({ x: 0, y: 0 }));
const Dead = defineTag('Dead');

test('ECS : création, composants, valeurs par défaut fusionnées', () => {
  const w = new World();
  const e = w.create();
  const p = w.add(e, Pos, { x: 5 });
  assert.deepEqual(p, { x: 5, y: 0 });
  assert.equal(w.has(e, Pos), true);
  assert.equal(w.has(e, Vel), false);
  assert.throws(() => w.get(e, Vel));
  assert.equal(w.tryGet(e, Vel), undefined);
});

test('ECS : requêtes incrémentales, all + none, onEnter/onExit', () => {
  const w = new World();
  const moving = w.query(Pos, Vel);
  const aliveMoving = w.query({ all: [Pos, Vel], none: [Dead] });
  const log: string[] = [];
  aliveMoving.onEnter((e) => log.push(`in${e}`));
  aliveMoving.onExit((e) => log.push(`out${e}:${w.has(e, Vel)}`));

  const a = w.create(), b = w.create(), c = w.create();
  w.add(a, Pos); w.add(a, Vel);
  w.add(b, Pos);
  w.add(c, Pos); w.add(c, Vel);
  assert.deepEqual([...moving.entities].sort(), [a, c]);
  w.add(c, Dead);
  assert.deepEqual(aliveMoving.entities, [a]);
  w.remove(c, Dead);
  assert.equal(aliveMoving.has(c), true);
  w.remove(a, Vel); // onExit voit encore le composant retiré
  assert.equal(moving.has(a), false);
  assert.deepEqual(log, [`in${a}`, `in${c}`, `out${c}:true`, `in${c}`, `out${a}:true`]);
});

test('ECS : requête créée après les entités', () => {
  const w = new World();
  for (let i = 0; i < 10; i++) {
    const e = w.create();
    w.add(e, Pos);
    if (i % 2) w.add(e, Vel);
  }
  assert.equal(w.query(Pos, Vel).size, 5);
  assert.equal(w.query(Vel, Pos), w.query(Pos, Vel), 'cache indépendant de l’ordre');
});

test('ECS : destruction différée sûre pendant l’itération, recyclage des ids', () => {
  const w = new World();
  const q = w.query(Pos);
  for (let i = 0; i < 100; i++) w.add(w.create(), Pos, { x: i });
  let visited = 0;
  w.addSystem((world) => {
    q.each((e) => {
      visited++;
      if (world.get(e, Pos).x % 2 === 0) world.destroy(e);
    });
  });
  w.run('update', 1 / 60);
  assert.equal(visited, 100);
  assert.equal(q.size, 50);
  assert.equal(w.entityCount, 50);
  const reused = w.create();
  assert.ok(reused <= 100);
  assert.equal(w.has(reused, Pos), false);
});

test('ECS : phases et ordre des systèmes', () => {
  const w = new World();
  const order: string[] = [];
  w.addSystem(() => order.push('b'), { order: 2 });
  w.addSystem(() => order.push('a'), { order: 1 });
  w.addSystem(() => order.push('fixed'), { phase: 'fixed' });
  const obj = { update: () => order.push('late'), init: () => order.push('init') };
  w.addSystem(obj, { phase: 'late' });
  w.run('update', 0);
  w.run('late', 0);
  w.run('fixed', 0);
  assert.deepEqual(order, ['init', 'a', 'b', 'late', 'fixed']);
  w.setSystemEnabled(obj, false);
  w.run('late', 0);
  assert.equal(order.length, 5);
});

test('ECS : 10 000 entités, itération rapide', () => {
  const w = new World();
  const q = w.query(Pos, Vel);
  for (let i = 0; i < 10000; i++) {
    const e = w.create();
    w.add(e, Pos);
    w.add(e, Vel, { x: 1, y: 2 });
  }
  const t0 = performance.now();
  for (let f = 0; f < 60; f++) {
    q.each((e) => {
      const p = w.get(e, Pos), v = w.get(e, Vel);
      p.x += v.x; p.y += v.y;
    });
  }
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms pour 60 frames`);
});

// ------------------------------------------------------------------ Boucle

test('Loop : pas fixes, interpolation, plafond de delta', () => {
  let fixed = 0, frames = 0, lastAlpha = -1;
  const loop = new Loop({ fixedUpdate: () => fixed++, update: (_dt, a) => { frames++; lastAlpha = a; }, render: () => {} }, { fixedStep: 1 / 60 });
  loop.tick(0);
  loop.tick(0.1); // 6 pas fixes
  assert.equal(fixed, 5, 'plafonné à maxFixedSteps');
  fixed = 0;
  loop.resetClock();
  loop.tick(10);
  loop.tick(10 + 1 / 120); // une demi-frame fixe
  assert.equal(fixed, 0);
  assert.ok(Math.abs(lastAlpha - 0.5) < 1e-6);
  loop.tick(10 + 1 / 60);
  assert.equal(fixed, 1);
  loop.tick(1000); // onglet en arrière-plan : delta plafonné à 0.25 s
  assert.ok(fixed <= 6);
  loop.time.timeScale = 0;
  const before = fixed;
  loop.tick(1000.5);
  assert.equal(fixed, before, 'timeScale 0 = gameplay en pause');
  assert.equal(frames, 7);
});

// ------------------------------------------------------------------ Divers

test('EventBus : on / once / off / désabonnement pendant émission', () => {
  const bus = new EventBus<{ hit: number; done: void }>();
  const got: number[] = [];
  const off = bus.on('hit', (n) => got.push(n));
  bus.once('hit', (n) => got.push(n * 10));
  bus.on('hit', () => off());
  bus.emit('hit', 1);
  bus.emit('hit', 2);
  assert.deepEqual(got, [1, 10]);
  let done = false;
  bus.on('done', () => (done = true));
  bus.emit('done');
  assert.ok(done);
});

test('Pool', () => {
  let resets = 0;
  const pool = new Pool(() => ({ v: 0 }), (o) => { o.v = 0; resets++; }, 2);
  const a = pool.acquire();
  a.v = 5;
  pool.release(a);
  assert.equal(pool.acquire(), a);
  assert.equal(a.v, 0);
  assert.equal(resets, 1);
  assert.equal(pool.size, 2);
});

test('math', () => {
  assert.equal(clamp(5, 0, 1), 1);
  assert.equal(remap(5, 0, 10, 100, 200), 150);
  assert.ok(Math.abs(angleDelta(0.1, Math.PI * 2 - 0.1) + 0.2) < 1e-9);
  // damp indépendant du framerate : 2 × 1/60 ≈ 1 × 1/30
  const a = damp(damp(0, 1, 5, 1 / 60), 1, 5, 1 / 60);
  const b = damp(0, 1, 5, 1 / 30);
  assert.ok(Math.abs(a - b) < 1e-9);
});

test('Random : déterministe, bornes, pondération', () => {
  const a = new Random('abysse'), b = new Random('abysse');
  const sa = Array.from({ length: 5 }, () => a.next());
  assert.deepEqual(sa, Array.from({ length: 5 }, () => b.next()));
  const r = new Random(42);
  for (let i = 0; i < 1000; i++) {
    const v = r.int(3, 7);
    assert.ok(v >= 3 && v <= 7 && Number.isInteger(v));
  }
  const counts = { a: 0, b: 0 };
  for (let i = 0; i < 10000; i++) counts[r.weighted([['a', 9], ['b', 1]] as const)]++;
  assert.ok(counts.a > 8500 && counts.a < 9500);
  assert.equal(hash2(3, 4, 1), hash2(3, 4, 1));
  assert.notEqual(hash2(3, 4, 1), hash2(4, 3, 1));
});

test('Noise : déterministe, continu, dans [-1, 1]', () => {
  const n1 = new Noise('x'), n2 = new Noise('x'), n3 = new Noise('y');
  assert.equal(n1.noise2(1.3, 4.7), n2.noise2(1.3, 4.7));
  assert.notEqual(n1.noise2(1.3, 4.7), n3.noise2(1.3, 4.7));
  let min = Infinity, max = -Infinity;
  for (let i = 0; i < 20000; i++) {
    const x = i * 0.137, y = i * 0.071;
    const v2 = n1.noise2(x, y), v3 = n1.noise3(x, y, i * 0.05);
    min = Math.min(min, v2, v3);
    max = Math.max(max, v2, v3);
  }
  assert.ok(min >= -1.0001 && max <= 1.0001, `[${min}, ${max}]`);
  assert.ok(min < -0.6 && max > 0.6, 'bonne amplitude');
  assert.ok(Math.abs(n1.noise2(5, 5) - n1.noise2(5.001, 5)) < 0.01, 'continuité');
  const r = n1.ridged2(3.3, 1.1);
  assert.ok(r >= 0 && r <= 1);
  assert.ok(Math.abs(n1.fbm2(2, 3)) <= 1);
});

// ------------------------------------------------------------------ Sauvegarde

class MemStorage implements StorageLike {
  map = new Map<string, string>();
  failWrites = false;
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.failWrites) throw new Error('QuotaExceeded'); this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
  key(i: number) { return [...this.map.keys()][i] ?? null; }
  get length() { return this.map.size; }
}

interface V1 { gold: number }
interface V2 { gold: number; gems: number; name: string }

test('Save : défauts, aller-retour, slots, migration, erreurs', () => {
  const storage = new MemStorage();
  const s1 = new SaveSystem<V1>({ key: 'jeu', version: 1, defaults: () => ({ gold: 0 }), storage });
  assert.deepEqual(s1.load('a'), { gold: 0 });
  assert.equal(s1.save('a', { gold: 50 }), true);
  assert.deepEqual(s1.load('a'), { gold: 50 });
  s1.save('b', { gold: 1 });
  assert.deepEqual(s1.list().map((s) => s.slot).sort(), ['a', 'b']);

  const s2 = new SaveSystem<V2>({
    key: 'jeu', version: 2, storage,
    defaults: () => ({ gold: 0, gems: 0, name: 'Héros' }),
    migrations: { 2: (old: V1) => ({ ...old, gems: old.gold / 10 }) },
  });
  assert.deepEqual(s2.load('a'), { gold: 50, gems: 5, name: 'Héros' });

  storage.map.set('jeu:save:c', '{corrompu');
  assert.deepEqual(s2.load('c'), { gold: 0, gems: 0, name: 'Héros' });
  assert.ok(s2.lastError);

  // Une sauvegarde plus récente que le jeu n'est pas écrasée silencieusement.
  s2.save('d', { gold: 1, gems: 1, name: 'x' });
  assert.deepEqual(s1.load('d'), { gold: 0 });
  assert.match(s1.lastError!, /plus récente/);

  storage.failWrites = true;
  assert.equal(s2.save('e', { gold: 1, gems: 1, name: 'x' }), false);
  storage.failWrites = false;

  const exported = s2.export('a')!;
  assert.equal(s2.import(exported, 'copie'), true);
  assert.deepEqual(s2.load('copie'), s2.load('a'));
  assert.equal(s2.import('n’importe quoi'), false);
});
