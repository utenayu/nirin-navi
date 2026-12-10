// JARTIC の一方通行・通行止めから通れない辺の表を作る（src/route/restrict.ts）試験。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Router } from '../src/route/astar.ts';
import { F_MOPED, F_MOTO, F_REVERSED, F_SMALL, type Graph } from '../src/route/graph.ts';
import { blockedEdges, type SegmentsJson } from '../src/route/restrict.ts';

const ALL = F_MOPED | F_SMALL | F_MOTO;

/**
 * 節点 0・1・2 を一列に並べ、0–1 は区間 0、1–2 は区間 1。形の順は小さい番号から大きい番号。
 * 辺: 0→1(区間0) 1→0(区間0・逆順) 1→2(区間1) 2→1(区間1・逆順)、と 0→2 の遠回り（区間 2、両方向）。
 */
function line(): Graph {
  const nodeLon = new Int32Array([1370000000, 1370010000, 1370020000]);
  const nodeLat = new Int32Array([350000000, 350000000, 350000000]);
  // 節点ごとの辺（CSR）
  const out: [number, number, number, number][][] = [
    [[1, 0, 0, 1000], [2, 2, 0, 5000]],
    [[0, 0, F_REVERSED, 1000], [2, 1, 0, 1000]],
    [[1, 1, F_REVERSED, 1000], [0, 2, F_REVERSED, 5000]],
  ];
  const csrOffset = new Uint32Array(4);
  const to: number[] = [];
  const seg: number[] = [];
  const flags: number[] = [];
  const len: number[] = [];
  out.forEach((es, i) => {
    csrOffset[i] = to.length;
    for (const [t, s, f, l] of es) {
      to.push(t);
      seg.push(s);
      flags.push(ALL | f);
      len.push(l);
    }
  });
  csrOffset[3] = to.length;
  const e32 = new Uint32Array(0);
  return {
    meta: {} as Graph['meta'], nodeLon, nodeLat, csrOffset,
    edgeTo: Uint32Array.from(to), edgeLenDm: Uint32Array.from(len), edgeFlags: Uint16Array.from(flags),
    edgeSpeed: new Uint8Array(to.length).fill(30), edgeSeg: Uint32Array.from(seg),
    segFirst: e32, segLast: e32, shapeLon: new Int32Array(0), shapeLat: new Int32Array(0),
  };
}

/** 辺の「出発→到着」の一覧。 */
function names(g: Graph, blocked: Uint8Array): string[] {
  const out: string[] = [];
  for (let u = 0; u < 3; u++) for (let e = g.csrOffset[u]; e < g.csrOffset[u + 1]; e++) if (blocked[e]) out.push(`${u}→${g.edgeTo[e]}`);
  return out;
}

const NOON = new Date('2026-12-10T12:00:00+09:00');
const MORNING = new Date('2026-12-10T08:00:00+09:00');

test('一方通行の向き: +1 は形の順が通れない、-1 は逆', () => {
  const g = line();
  const seg = (sign: number): SegmentsJson => ({ source: {}, rules: [{ m: 7, w: null }], oneway: [[0, sign, 0]], closure: [] });
  assert.deepEqual(names(g, blockedEdges(g, seg(1), F_MOPED, NOON).blocked), ['0→1']);
  assert.deepEqual(names(g, blockedEdges(g, seg(-1), F_MOPED, NOON).blocked), ['1→0']);
});

test('通行止めは両方向。区分と時刻で効くものだけ', () => {
  const g = line();
  const seg: SegmentsJson = {
    source: {},
    rules: [
      { m: F_MOPED, w: null }, // 原付一種だけ・いつも
      { m: 7, w: [[700, 900, 0]] }, // 全区分・7〜9 時
    ],
    oneway: [[1, 1, 1]],
    closure: [[0, 0]],
  };
  assert.deepEqual(names(g, blockedEdges(g, seg, F_MOPED, NOON).blocked), ['0→1', '1→0']);
  assert.deepEqual(names(g, blockedEdges(g, seg, F_MOTO, NOON).blocked), []);
  assert.deepEqual(names(g, blockedEdges(g, seg, F_MOTO, MORNING).blocked), ['1→2']);
  const b = blockedEdges(g, seg, F_MOPED, MORNING);
  assert.deepEqual(names(g, b.blocked), ['0→1', '1→0', '1→2']);
  assert.equal(b.edges, 3);
});

test('経路は通れない辺を避けて遠回りする', () => {
  const g = line();
  const r = new Router(g);
  assert.deepEqual(r.route(0, 2, { cls: 'moto' }).nodes, [0, 1, 2]);
  const seg: SegmentsJson = { source: {}, rules: [{ m: 7, w: null }], oneway: [[1, 1, 0]], closure: [] };
  const { blocked } = blockedEdges(g, seg, F_MOTO, NOON);
  assert.deepEqual(r.route(0, 2, { cls: 'moto', blocked }).nodes, [0, 2]);
  // 逆向き（2→0）は通れる向きなので近い道のまま
  assert.deepEqual(r.route(2, 0, { cls: 'moto', blocked }).nodes, [2, 1, 0]);
});
