// 高速・有料道路の案内（src/route/motorway.ts・guide.ts・service.ts）の試験。入口・出口・料金所・高架の下の一般道・
// 反対車線のある小さな道路網で確かめる。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CLASS_SHIFT, F_MOPED, F_MOTO, F_MOTORWAY, F_SMALL, type Graph } from '../src/route/graph.ts';
import { Guide, maneuvers, turnPhrase } from '../src/route/guide.ts';
import { MotorwayIndex, motorwayProfile, routeParts, type MotorwayJson } from '../src/route/motorway.ts';
import { RouteService } from '../src/route/service.ts';

const LON0 = 137;
const LAT0 = 35;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 111195;
const ll = (x: number, y: number) => ({ lon: LON0 + x / KX, lat: LAT0 + y / KY });

// 節点（東・北の m）
const P: Record<number, [number, number]> = {
  0: [0, 0], 1: [300, 0], 9: [300, -300], // 一般道
  2: [500, 60], 3: [800, 100], 10: [-2000, 100], // 入口ランプ・本線に合流
  30: [5500, 100], 4: [8000, 100], 5: [12000, 100], // 本線（4 で出口が分かれる）
  6: [8300, 40], 7: [8600, 0], 8: [9000, -300], // 出口ランプ・一般道・目的地
  11: [12000, 130], 12: [8000, 130], 13: [800, 130], // 反対車線（西行き）
  20: [4400, 90], 21: [4700, 90], // 高架の下の一般道
};
const ALL = F_MOPED | F_SMALL | F_MOTO;
const MW = F_MOTO | F_MOTORWAY;
const C = (c: number) => c << CLASS_SHIFT;
// [始め, 終わり, 旗, 速さ, 両方向か]
const EDGES: [number, number, number, number, boolean][] = [
  [0, 1, ALL | C(12), 30, true], [1, 9, ALL | C(12), 30, true], [7, 8, ALL | C(12), 30, true],
  [9, 20, ALL | C(12), 30, true], [20, 21, ALL | C(12), 30, true], [21, 7, ALL | C(12), 30, true],
  [1, 2, MW | C(2), 40, false], [2, 3, MW | C(2), 40, false], // 入口ランプ
  [10, 3, MW | C(1), 80, false], [3, 30, MW | C(1), 80, false], [30, 4, MW | C(1), 80, false], [4, 5, MW | C(1), 80, false], // 本線
  [4, 6, MW | C(2), 40, false], [6, 7, MW | C(2), 40, false], // 出口ランプ
  [11, 12, MW | C(1), 80, false], [12, 13, MW | C(1), 80, false], // 反対車線
];
const N = 31;

function graph(): Graph {
  const nodeLon = new Int32Array(N);
  const nodeLat = new Int32Array(N);
  for (let v = 0; v < N; v++) {
    const [x, y] = P[v] ?? [50000 + v, 50000];
    const p = ll(x, y);
    nodeLon[v] = Math.round(p.lon * 1e7);
    nodeLat[v] = Math.round(p.lat * 1e7);
  }
  const list: [number, number, number, number, number][] = []; // [from, to, flags, speed, seg]
  EDGES.forEach(([a, b, f, sp, both], seg) => {
    list.push([a, b, f, sp, seg]);
    if (both) list.push([b, a, f, sp, seg]);
  });
  list.sort((p, q) => p[0] - q[0]);
  const csrOffset = new Uint32Array(N + 1);
  for (const [a] of list) csrOffset[a + 1]++;
  for (let i = 0; i < N; i++) csrOffset[i + 1] += csrOffset[i];
  const len = (a: number, b: number) => Math.hypot(P[a][0] - P[b][0], P[a][1] - P[b][1]);
  const e32 = new Uint32Array(0);
  return {
    meta: {} as Graph['meta'], nodeLon, nodeLat, csrOffset,
    edgeTo: Uint32Array.from(list.map((e) => e[1])),
    edgeLenDm: Uint32Array.from(list.map((e) => Math.round(len(e[0], e[1]) * 10))),
    edgeFlags: Uint16Array.from(list.map((e) => e[2])),
    edgeSpeed: Uint8Array.from(list.map((e) => e[3])),
    edgeSeg: Uint32Array.from(list.map((e) => e[4])),
    segFirst: e32, segLast: e32, shapeLon: new Int32Array(0), shapeLat: new Int32Array(0),
  };
}

const seg = (a: number, b: number) => EDGES.findIndex((e) => e[0] === a && e[1] === b);
const MWJSON: MotorwayJson = {
  names: ['東名高速道路', '小牧', '一宮', '入口IC', '出口IC', 'テスト料金所'],
  segs: [[seg(3, 30), 0, -1], [seg(30, 4), 0, -1], [seg(1, 2), -1, 1], [seg(4, 6), -1, 2]],
  junctions: [[3, 3, ''], [4, 4, '']],
  tolls: [[Math.round(ll(8150, 70).lon * 1e5), Math.round(ll(8150, 70).lat * 1e5), 5]],
};

function setup() {
  const g = graph();
  const svc = new RouteService(g, { nodes: N, edges: 0, files: {} as never }, 'http://x/');
  const plan = svc.plan(ll(0, 0), ll(9000, -300), { cls: 'moto' })!;
  const mw = new MotorwayIndex(MWJSON);
  const items = maneuvers(g, plan, 'moto', undefined, mw);
  const profile = motorwayProfile(g, plan, F_MOTO, mw);
  return { g, svc, plan, mw, items, profile };
}

test('高速の入口・出口を地点にし、名前・道・方面を付ける', () => {
  const { plan, items } = setup();
  assert.deepEqual(plan.result.nodes, [0, 1, 2, 3, 30, 4, 6, 7, 8], '高速を通る経路');
  const hw = items.filter((m) => m.hw).map((m) => ({ hw: m.hw, kind: m.kind, name: m.name, road: m.road, dest: m.dest }));
  assert.deepEqual(hw, [
    { hw: 'enter', kind: 'slightLeft', name: '入口IC', road: '東名高速道路', dest: '小牧' },
    { hw: 'exit', kind: 'slightRight', name: '出口IC', road: undefined, dest: '一宮' },
  ]);
  const [enter, exit] = items.filter((m) => m.hw);
  assert.equal(turnPhrase(enter), '左方向、入口ICから東名高速道路に入ります。小牧方面です');
  assert.equal(turnPhrase(exit), '出口ICで降ります。右側の出口です。一宮方面');
});

test('高速の範囲・降りられる地点・料金所の位置', () => {
  const { profile } = setup();
  assert.equal(profile.ranges.length, 1);
  const [a, b] = profile.ranges[0];
  assert.ok(Math.abs(a - 300) < 5 && Math.abs(b - 8650) < 60, `${a} ${b}`);
  // 範囲の始め（入口）と、本線から出口が分かれる 4（0→1 の 300 m・入口ランプ 209 m＋302 m・本線 7.2 km で約 8.01 km）。
  // 高速を降りた後の一般道の交差点（7）は入れない
  assert.equal(profile.leaves.length, 2, String(profile.leaves));
  assert.ok(Math.abs(profile.leaves[1] - 8011) < 20, String(profile.leaves));
  assert.equal(profile.tolls.length, 1);
});

test('出口は 2 km・1 km・直前に知らせ、料金所の手前でも知らせる', () => {
  const { plan, items, profile } = setup();
  const guide = new Guide(plan, items, profile);
  const said: string[] = [];
  for (let x = 4000; x <= 8700; x += 50) {
    const y = x <= 8000 ? 100 : 100 - ((x - 8000) / 300) * 60;
    const p = ll(x, Math.max(0, y));
    for (const s of guide.update(p.lon, p.lat, 10, 80).speeches) said.push(s.text);
  }
  assert.deepEqual(said.filter((t) => t.includes('出口IC')), [
    '2キロ先、出口ICで降ります。右側の出口です。一宮方面',
    '1キロ先、出口ICで降ります。右側の出口です。一宮方面',
    'まもなく、出口ICで降ります。右側の出口です。一宮方面',
  ]);
  assert.equal(said.filter((t) => t === 'まもなく料金所です').length, 1);
});

test('高速の上では、位置が大きくずれても降り口から遠ければ外れにしない', () => {
  const { plan, items, profile } = setup();
  const guide = new Guide(plan, items, profile);
  for (let x = 1500; x <= 4500; x += 100) guide.update(ll(x, 100).lon, ll(x, 100).lat, 10, 80);
  assert.equal(guide.onMotorway, true);
  // 高架・ビルの谷で 300 m ずれた位置が 20 回続いても外れない
  for (let i = 0; i < 20; i++) {
    const { state } = guide.update(ll(4600 + i * 20, 400).lon, ll(4600 + i * 20, 400).lat, 30, 80);
    assert.equal(state.offRoute, false, `${i} 回目`);
  }
  // 戻れば普通に進む
  const { state } = guide.update(ll(5100, 100).lon, ll(5100, 100).lat, 10, 80);
  assert.ok(state.lateral < 20 && Math.abs(state.along - 5111) < 20, `${state.along}`);
});

test('出口で降りずに本線を進むと、続けて 8 回離れたら外れにする（一般道の 3 回より慎重に）', () => {
  const { plan, items, profile } = setup();
  const guide = new Guide(plan, items, profile);
  for (let x = 6000; x <= 8000; x += 100) guide.update(ll(x, 100).lon, ll(x, 100).lat, 10, 80);
  const off: boolean[] = [];
  for (let i = 0; i < 10; i++) off.push(guide.update(ll(8700 + i * 100, 100).lon, ll(8700 + i * 100, 100).lat, 10, 80).state.offRoute);
  assert.deepEqual(off, [false, false, false, false, false, false, false, true, true, true]);
});

test('高速の上で探し直すときは、前方の同じ向きの高速の節点から（高架の下の一般道・反対車線から出ない）', () => {
  const { svc } = setup();
  const from = ll(4500, 100);
  const to = ll(9000, -300);
  const onMw = svc.plan(from, to, { cls: 'moto' }, 90, true)!;
  assert.equal(onMw.result.nodes[0], 30, '前方の本線の節点（反対車線の 12 でない）');
  const plain = svc.plan(from, to, { cls: 'moto' }, 90, false)!;
  assert.equal(plain.result.nodes[0], 21, '高速と分からなければ近くの一般道から');
});

test('ルート線を高速・有料道路の部分とほかに分け、つなぎ目の点は両方に入れる', () => {
  const { g, plan } = setup();
  const parts = routeParts(g, plan);
  assert.deepEqual(parts.map((p) => p.hw), [false, true, false], '一般道・高速（入口ランプから出口ランプまで）・一般道');
  const at = (v: number) => plan.coords[plan.nodeAt[plan.result.nodes.indexOf(v)]];
  assert.deepEqual(parts[1].coords[0], at(1), '高速の部分は入口ランプの始め（節点 1）から');
  assert.deepEqual(parts[1].coords[parts[1].coords.length - 1], at(7), '出口ランプの終わり（節点 7）まで');
  assert.deepEqual(parts[0].coords[parts[0].coords.length - 1], parts[1].coords[0], 'つなぎ目が同じ点');
  assert.equal(parts.reduce((n, p) => n + p.coords.length, 0), plan.coords.length + parts.length - 1, '点を落とさない');
});
