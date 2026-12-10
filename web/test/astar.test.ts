// A* の試験: ランダムな格子の道路網で、素朴な Dijkstra と所要時間が一致するか。
// 実行方法: cd web && npm test（Node 22.6 以上。型を消して直接走らせる）

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLASS_RULES, Router, type VehicleClass } from '../src/route/astar.ts';
import { F_MOPED, F_MOTO, F_MOTORWAY, F_SMALL, F_TOLL, type Graph } from '../src/route/graph.ts';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** W×H の格子。横・縦に区間を張り、速さ・通れる区分・一方通行をランダムにする。 */
function makeGrid(w: number, h: number, seed: number): Graph {
  const rand = rng(seed);
  const n = w * h;
  const nodeLon = new Int32Array(n);
  const nodeLat = new Int32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      nodeLon[i] = 1370000000 + x * 9000 + Math.floor(rand() * 2000); // 約 80 m 間隔
      nodeLat[i] = 350000000 + y * 9000 + Math.floor(rand() * 2000);
    }
  }
  const adj: { to: number; len: number; flags: number; speed: number }[][] = Array.from({ length: n }, () => []);
  const addPair = (a: number, b: number) => {
    const dx = (nodeLon[a] - nodeLon[b]) * Math.cos(35 * Math.PI / 180);
    const dy = nodeLat[a] - nodeLat[b];
    const chord = Math.sqrt(dx * dx + dy * dy) * (111195 / 1e7);
    const len = Math.round(chord * (1 + rand() * 0.3) * 10); // 曲がりの分だけ長い
    const r = rand();
    let flags = F_MOPED | F_SMALL | F_MOTO;
    if (r < 0.05) flags = F_MOTO | F_MOTORWAY | F_TOLL; // 有料の高速道路
    else if (r < 0.08) flags = F_MOTO | F_MOTORWAY; // 無料の自動車専用道路
    else if (r < 0.14) flags = F_SMALL | F_MOTO;
    else if (r < 0.2) flags = F_MOPED | F_SMALL | F_MOTO | F_TOLL; // 高速でない有料道路
    const speed = [20, 30, 40, 50, 60, 80, 100][Math.floor(rand() * 7)];
    const oneway = rand() < 0.15;
    adj[a].push({ to: b, len, flags, speed });
    if (!oneway) adj[b].push({ to: a, len, flags, speed });
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (x + 1 < w && rand() < 0.9) addPair(i, i + 1);
      if (y + 1 < h && rand() < 0.9) addPair(i, i + w);
    }
  }
  const m = adj.reduce((s, a) => s + a.length, 0);
  const csrOffset = new Uint32Array(n + 1);
  const edgeTo = new Uint32Array(m);
  const edgeLenDm = new Uint32Array(m);
  const edgeFlags = new Uint16Array(m);
  const edgeSpeed = new Uint8Array(m);
  let k = 0;
  for (let i = 0; i < n; i++) {
    csrOffset[i] = k;
    for (const e of adj[i]) {
      edgeTo[k] = e.to;
      edgeLenDm[k] = e.len;
      edgeFlags[k] = e.flags;
      edgeSpeed[k] = e.speed;
      k++;
    }
  }
  csrOffset[n] = k;
  const empty32 = new Uint32Array(0);
  return {
    meta: {} as Graph['meta'], nodeLon, nodeLat, csrOffset, edgeTo, edgeLenDm, edgeFlags, edgeSpeed,
    edgeSeg: new Uint32Array(m), segFirst: empty32, segLast: empty32,
    shapeLon: new Int32Array(0), shapeLat: new Int32Array(0),
  };
}

/** 素朴な Dijkstra（比べる相手。配列を全部見て最小を選ぶ）。 */
function dijkstra(g: Graph, src: number, dst: number, cls: VehicleClass, avoid: boolean, avoidToll = false): number {
  const { mask, capKmh } = CLASS_RULES[cls];
  const n = g.nodeLon.length;
  const dist = new Float64Array(n).fill(Infinity);
  const done = new Uint8Array(n);
  dist[src] = 0;
  for (;;) {
    let u = -1;
    for (let i = 0; i < n; i++) if (!done[i] && dist[i] < Infinity && (u < 0 || dist[i] < dist[u])) u = i;
    if (u < 0) return Infinity;
    if (u === dst) return dist[u];
    done[u] = 1;
    for (let e = g.csrOffset[u]; e < g.csrOffset[u + 1]; e++) {
      const f = g.edgeFlags[e];
      if (!(f & mask)) continue;
      const motorway = (f & F_MOTORWAY) !== 0;
      if (avoid && motorway) continue;
      if (avoidToll && !motorway && (f & F_TOLL) !== 0) continue;
      const v = g.edgeTo[e];
      const t = dist[u] + g.edgeLenDm[e] / 10 / (Math.min(g.edgeSpeed[e], capKmh) / 3.6);
      if (t < dist[v]) dist[v] = t;
    }
  }
}

test('A* の所要時間が Dijkstra と一致する（区分 3 つ・高速／その他の有料道路を避ける・避けない）', () => {
  const g = makeGrid(25, 25, 42);
  const router = new Router(g);
  const rand = rng(7);
  let compared = 0;
  let unreachable = 0;
  let tollChanged = 0; // その他の有料道路を避けると所要時間が変わった組（避ける処理を本当に通ったか）
  for (let i = 0; i < 60; i++) {
    const a = Math.floor(rand() * 625);
    const b = Math.floor(rand() * 625);
    for (const cls of ['moped', 'small', 'moto'] as VehicleClass[]) {
      for (const [avoid, avoidToll] of [[false, false], [true, false], [false, true], [true, true]]) {
        const want = dijkstra(g, a, b, cls, avoid, avoidToll);
        if (avoidToll && want !== dijkstra(g, a, b, cls, avoid, false)) tollChanged++;
        const got = router.route(a, b, { cls, avoidMotorway: avoid, avoidToll });
        if (want === Infinity) {
          assert.equal(got.found, false, `${a}->${b} ${cls}`);
          unreachable++;
          continue;
        }
        assert.ok(got.found, `${a}->${b} ${cls} が見つからない`);
        assert.ok(Math.abs(got.seconds - want) < 1e-6, `${a}->${b} ${cls} ${avoid}/${avoidToll}: ${got.seconds} != ${want}`);
        for (const e of got.edges) {
          const f = g.edgeFlags[e];
          if (avoid) assert.equal(f & F_MOTORWAY, 0, '使わない高速道路を通った');
          if (avoidToll) assert.ok(!(f & F_TOLL) || f & F_MOTORWAY, '使わない有料道路を通った');
        }
        // 経路の区間をたどると所要時間が合う・つながっている
        let t = 0;
        let cur = a;
        for (const e of got.edges) {
          assert.ok(e >= g.csrOffset[cur] && e < g.csrOffset[cur + 1], '区間がつながっていない');
          t += g.edgeLenDm[e] / 10 / (Math.min(g.edgeSpeed[e], CLASS_RULES[cls].capKmh) / 3.6);
          cur = g.edgeTo[e];
        }
        assert.equal(cur, b);
        assert.ok(Math.abs(t - want) < 1e-6);
        compared++;
      }
    }
  }
  console.log(`比べた組 ${compared}・着けない組 ${unreachable}・有料を避けて変わった組 ${tollChanged}`);
  assert.ok(tollChanged > 10, `有料道路を避ける場面が少ない: ${tollChanged}`);
  assert.ok(compared > 200, `比べた組が少ない: ${compared}`);
});

test('原付一種は原付一種の通れない区間を使わない', () => {
  const g = makeGrid(15, 15, 3);
  const router = new Router(g);
  for (let a = 0; a < 225; a += 17) {
    const r = router.route(a, 224 - a, { cls: 'moped' });
    for (const e of r.edges) assert.ok(g.edgeFlags[e] & F_MOPED);
  }
});
