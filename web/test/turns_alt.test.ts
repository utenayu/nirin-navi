// 右左折禁止（astar.ts の turns）と別の経路（service.ts の alternatives）の試験。区間の番号つきの格子で確かめる。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Router, turnForbidden, turnIndex, type RouteResult } from '../src/route/astar.ts';
import { F_MOPED, F_MOTO, F_SMALL, type Graph } from '../src/route/graph.ts';
import { RouteService, sharedShare, ALT_MAX_RATIO, ALT_MAX_SHARE } from '../src/route/service.ts';
import type { GraphIndex } from '../src/route/load.ts';

const STEP = 27000; // 1e-7 度。緯度で約 300 m
const X0 = 1370000000;
const Y0 = 350000000;

/** W×H の格子（両方向・全区分・時速 30 km）。節点は y*W+x。区間（隣どうしの道 1 本）ごとに番号を付ける。 */
function grid(w: number, h: number): { g: Graph; seg: (a: number, b: number) => number } {
  const n = w * h;
  const nodeLon = new Int32Array(n);
  const nodeLat = new Int32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    nodeLon[y * w + x] = X0 + x * STEP;
    nodeLat[y * w + x] = Y0 + y * STEP;
  }
  const segOf = new Map<string, number>();
  const key = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    for (const j of [x + 1 < w ? i + 1 : -1, y + 1 < h ? i + w : -1]) {
      if (j < 0) continue;
      adj[i].push(j);
      adj[j].push(i);
      segOf.set(key(i, j), segOf.size);
    }
  }
  const m = adj.reduce((s, a) => s + a.length, 0);
  const csrOffset = new Uint32Array(n + 1);
  const edgeTo = new Uint32Array(m);
  const edgeLenDm = new Uint32Array(m);
  const edgeSeg = new Uint32Array(m);
  const edgeFlags = new Uint16Array(m).fill(F_MOPED | F_SMALL | F_MOTO);
  const edgeSpeed = new Uint8Array(m).fill(30);
  let k = 0;
  for (let i = 0; i < n; i++) {
    csrOffset[i] = k;
    for (const j of adj[i]) {
      edgeTo[k] = j;
      const dx = (nodeLon[j] - nodeLon[i]) * Math.cos((35 * Math.PI) / 180);
      const dy = nodeLat[j] - nodeLat[i];
      edgeLenDm[k] = Math.round(Math.hypot(dx, dy) * 0.0111195 * 10);
      edgeSeg[k] = segOf.get(key(i, j))!;
      k++;
    }
  }
  csrOffset[n] = k;
  const e32 = new Uint32Array(0);
  const g: Graph = {
    meta: {} as Graph['meta'], nodeLon, nodeLat, csrOffset, edgeTo, edgeLenDm, edgeFlags, edgeSpeed,
    edgeSeg, segFirst: e32, segLast: e32, shapeLon: new Int32Array(0), shapeLat: new Int32Array(0),
  };
  return { g, seg: (a, b) => segOf.get(key(a, b))! };
}

/** 経路の中の「節点 v に a から入って b へ出る」曲がり方があるか。 */
function passes(r: RouteResult, a: number, v: number, b: number): boolean {
  for (let i = 1; i + 1 < r.nodes.length; i++) if (r.nodes[i - 1] === a && r.nodes[i] === v && r.nodes[i + 1] === b) return true;
  return false;
}

/** 経路の所要時間を辺から数え直す（秒）。 */
function seconds(g: Graph, r: RouteResult): number {
  return r.edges.reduce((s, e) => s + g.edgeLenDm[e] / 10 / (Math.min(g.edgeSpeed[e], 30) / 3.6), 0);
}

test('右左折禁止の規則の読み方', () => {
  const rules: [number, number, number][] = [[1, 2, 0], [3, 4, 1], [3, 5, 1]];
  assert.equal(turnForbidden(rules, 1, 2), true); // 禁止
  assert.equal(turnForbidden(rules, 1, 9), false); // 規則の無い出方
  assert.equal(turnForbidden(rules, 3, 4), false); // only の出方
  assert.equal(turnForbidden(rules, 3, 5), false);
  assert.equal(turnForbidden(rules, 3, 6), true); // only 以外
  assert.equal(turnForbidden(rules, 7, 6), false); // 別の区間から入った
  const idx = turnIndex([[4, 1, 2, 0], [4, 3, 4, 1], [5, 0, 0, 0]]);
  assert.deepEqual(idx.get(4), [[1, 2, 0], [3, 4, 1]]);
  assert.deepEqual(idx.get(5), [[0, 0, 0]]);
});

test('右左折禁止の交差点では曲がらない', () => {
  // 3×3 の格子。下の真ん中(1) → 右の真ん中(5)。1→4→5 と 1→2→5 が同じ長さで最短
  const { g, seg } = grid(3, 3);
  const r = new Router(g);
  const plain = r.route(1, 5, { cls: 'moped' });
  assert.ok(plain.found);
  assert.equal(plain.nodes.length, 3);
  // 4 での右折（1-4 から 4-5）と 2 での左折（1-2 から 2-5）を禁じる
  const turns = turnIndex([[4, seg(1, 4), seg(4, 5), 0], [2, seg(1, 2), seg(2, 5), 0]]);
  const t = r.route(1, 5, { cls: 'moped', turns });
  assert.ok(t.found);
  assert.equal(passes(t, 1, 4, 5), false);
  assert.equal(passes(t, 1, 2, 5), false);
  assert.ok(t.nodes.length > 3, `遠回りになる: ${t.nodes.join('→')}`);
  // 直進のみ（4 で 1-4 から 4-7 だけ）なら 1→2→5
  const only = r.route(1, 5, { cls: 'moped', turns: turnIndex([[4, seg(1, 4), seg(4, 7), 1]]) });
  assert.deepEqual(only.nodes, [1, 2, 5]);
});

test('別の経路: 重なりが少なく、遅すぎず、所要時間は重みを除いた値', () => {
  // 5×5 の格子で左下(0) → 右上(24)。同じ長さの道がたくさんある
  const { g } = grid(5, 5);
  const svc = new RouteService(g, {} as GraphIndex, 'http://localhost/');
  const from = { lon: g.nodeLon[0] / 1e7, lat: g.nodeLat[0] / 1e7 };
  const to = { lon: g.nodeLon[24] / 1e7, lat: g.nodeLat[24] / 1e7 };
  const base = svc.plan(from, to, { cls: 'moped' });
  assert.ok(base);
  const alts = svc.alternatives(base!, { cls: 'moped' }, 2);
  assert.equal(alts.length, 2);
  const all = [base!.result, ...alts.map((a) => a.result)];
  for (const a of alts) {
    assert.ok(Math.abs(a.result.seconds - seconds(g, a.result)) < 1e-6, '重みを含まない');
    assert.ok(a.result.seconds <= base!.result.seconds * ALT_MAX_RATIO + 120);
    assert.equal(a.result.nodes[0], 0);
    assert.equal(a.result.nodes[a.result.nodes.length - 1], 24);
  }
  for (let i = 0; i < all.length; i++) for (let j = 0; j < all.length; j++) {
    if (i !== j) assert.ok(sharedShare(g, all[i], all[j]) <= ALT_MAX_SHARE, `${i} と ${j} が重なりすぎ`);
  }
  // 1 本道（1×4）では別の経路は無い
  const line = grid(4, 1).g;
  const s2 = new RouteService(line, {} as GraphIndex, 'http://localhost/');
  const p2 = s2.plan({ lon: line.nodeLon[0] / 1e7, lat: line.nodeLat[0] / 1e7 }, { lon: line.nodeLon[3] / 1e7, lat: line.nodeLat[3] / 1e7 }, { cls: 'moped' });
  assert.deepEqual(s2.alternatives(p2!, { cls: 'moped' }, 2), []);
});
