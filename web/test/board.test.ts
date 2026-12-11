// 高速の分岐の案内板（src/route/board.ts）の試験。本線の途中の出口・JCT の分かれ道・その先の出口がある小さな道路網で、
// 板を出す所・左右・路線番号・方面（OSM の destination と、IC・JCT の名前から作る方面）・車線の矢印を確かめる。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { boardDistance, boardRefs, highwayBoards, isRestArea, placeWord } from '../src/route/board.ts';
import { CLASS_SHIFT, F_MOPED, F_MOTO, F_MOTORWAY, F_SMALL, type Graph } from '../src/route/graph.ts';
import { MotorwayIndex, type MotorwayJson } from '../src/route/motorway.ts';
import { RouteService } from '../src/route/service.ts';

const LON0 = 137;
const LAT0 = 35;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 111195;
const ll = (x: number, y: number) => ({ lon: LON0 + x / KX, lat: LAT0 + y / KY });

// 節点（東・北の m）
const P: Record<number, [number, number]> = {
  0: [0, 0], 1: [300, 0], 2: [500, 60], 3: [800, 100], // 一般道・入口ランプ
  30: [3000, 100], 31: [3300, 40], 32: [3600, -200], // 本線の途中の出口（経路は通り過ぎる）
  4: [5000, 100], 5: [10000, 100], // JCT（4）と、まっすぐ進む本線
  6: [5200, -60], 7: [5600, -300], 8: [5600, -5000], 11: [5600, -9000], // 右へ分かれる渡り線と、その先の本線
  9: [5800, -5300], 10: [6000, -5400], // 8 で降りる出口と一般道（目的地）
};
const ALL = F_MOPED | F_SMALL | F_MOTO;
const MW = F_MOTO | F_MOTORWAY;
const C = (c: number) => c << CLASS_SHIFT;
// [始め, 終わり, 旗, 速さ, 両方向か]
const EDGES: [number, number, number, number, boolean][] = [
  [0, 1, ALL | C(12), 30, true], [31, 32, ALL | C(12), 30, true], [9, 10, ALL | C(12), 30, true],
  [1, 2, MW | C(2), 40, false], [2, 3, MW | C(2), 40, false], // 入口ランプ
  [3, 30, MW | C(1), 80, false], [30, 4, MW | C(1), 80, false], [4, 5, MW | C(1), 80, false], // 東名
  [30, 31, MW | C(2), 40, false], // 途中の出口
  [4, 6, MW | C(2), 60, false], [6, 7, MW | C(2), 60, false], // JCT の渡り線
  [7, 8, MW | C(1), 80, false], [8, 11, MW | C(1), 80, false], // 伊勢湾岸
  [8, 9, MW | C(2), 40, false], // 降りる出口
];
const N = 33;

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
// names の番号: 0 東名 1 伊勢湾岸 2 E1 3 E1A 4 豊田・岡崎 5 名港JCT 6 小牧IC 7 豊田東IC 8 岡崎IC 9 turn:lanes
function mwJson(turnLanes: boolean): MotorwayJson {
  return {
    names: ['東名高速道路', '伊勢湾岸自動車道', 'E1', 'E1A', '豊田・岡崎', '名港JCT', '小牧IC', '豊田東IC', '岡崎IC', 'through|through|slight_right'],
    // [区間, 名前, 方面, 路線番号, 車線数, turn:lanes, 方面の路線番号, 方面の車線]
    segs: [
      [seg(3, 30), 0, -1, 2, 3],
      [seg(30, 4), 0, -1, 2, 3, turnLanes ? 9 : -1],
      [seg(4, 5), 0, -1, 2, 2],
      [seg(4, 6), -1, 4, -1, 1, -1, 3],
      [seg(7, 8), 1, -1, 3, 2],
      [seg(8, 11), 1, -1, 3, 2],
    ],
    junctions: [[4, 5, ''], [5, 6, ''], [8, 7, '12'], [11, 8, '']],
    tolls: [],
  };
}

function boards(turnLanes = false) {
  const g = graph();
  const svc = new RouteService(g, { nodes: N, edges: 0, files: {} as never }, 'http://x/');
  const plan = svc.plan(ll(0, 0), ll(6000, -5400), { cls: 'moto' })!;
  return { plan, list: highwayBoards(g, plan, new MotorwayIndex(mwJson(turnLanes)), F_MOTO) };
}

test('JCT の分かれ道と降りる出口に板を出し、本線を通り過ぎるだけの出口には出さない', () => {
  const { plan, list } = boards();
  assert.deepEqual(plan.result.nodes, [0, 1, 2, 3, 30, 4, 6, 7, 8, 9, 10], 'JCT で右へ分かれて 8 で降りる経路');
  assert.deepEqual(list.map((b) => [b.node, b.title, b.num]), [[4, '名港JCT', undefined], [8, '豊田東IC', '12']]);
  assert.ok(list[0].at > 4000 && list[0].at < list[1].at, `${list[0].at} ${list[1].at}`);
  // 板の出し始め: 2 km 手前。ただし高速に入った所（入口ランプの始め＝節点 1、経路の始めから 300 m）より前にはしない
  const entry = plan.coords.length ? 300 : 0;
  for (const b of list) assert.ok(Math.abs(b.from - Math.max(b.at - 2000, entry)) < 1, `${b.from} ${b.at}`);
});

test('JCT の板: 左から順に、路線番号・道の名前・方面（OSM の方面と、その先の IC の名前から作った方面）', () => {
  const [jct] = boards().list;
  assert.deepEqual(jct.branches.map(({ side, refs, road, dests, auto, exit, onRoute }) => ({ side, refs, road, dests, auto, exit, onRoute })), [
    { side: 'straight', refs: ['E1'], road: '東名高速道路', dests: ['小牧'], auto: true, exit: false, onRoute: false },
    { side: 'right', refs: ['E1A'], road: '伊勢湾岸自動車道', dests: ['豊田', '岡崎'], auto: false, exit: false, onRoute: true },
  ]);
});

test('出口の板: 降りる道は出口の名前、本線はその先の IC の名前を方面にする', () => {
  const exit = boards().list[1];
  assert.deepEqual(exit.branches.map(({ side, refs, dests, auto, exit: ex, onRoute }) => ({ side, refs, dests, auto, exit: ex, onRoute })), [
    { side: 'left', refs: [], dests: ['豊田東'], auto: true, exit: true, onRoute: true },
    { side: 'straight', refs: ['E1A'], dests: ['岡崎'], auto: true, exit: false, onRoute: false },
  ]);
  assert.equal(exit.lanes, null, '車線数が無ければ矢印を出さない');
});

test('車線の矢印: 車線数が分かれた先の合計と同じなら推定し、turn:lanes があればそれを使う', () => {
  const [byCount] = boards(false).list;
  assert.equal(byCount.lanesFrom, 'count');
  assert.deepEqual(byCount.lanes, [
    { turns: ['straight'], route: false }, { turns: ['straight'], route: false }, { turns: ['right'], route: true },
  ]);
  const [byOsm] = boards(true).list;
  assert.equal(byOsm.lanesFrom, 'osm');
  assert.deepEqual(byOsm.lanes, [
    { turns: ['straight'], route: false }, { turns: ['straight'], route: false }, { turns: ['right'], route: true },
  ]);
});

test('路線番号・方面の字・距離の字', () => {
  assert.deepEqual(boardRefs('E1A;475;C3'), ['E1A', 'C3']);
  assert.deepEqual(boardRefs(undefined), []);
  assert.equal(placeWord('豊田JCT'), '豊田');
  assert.equal(placeWord('名古屋西IC'), '名古屋西');
  assert.equal(placeWord('東海IC（名古屋方面）'), '東海');
  assert.equal(placeWord('刈谷PA/スマートIC(上り)'), '刈谷');
  assert.equal(placeWord('浜名湖SA (下り)'), '浜名湖');
  assert.equal(placeWord('せと赤津IC/PA(内回り)'), 'せと赤津');
  assert.equal(isRestArea('豊田上郷SA/スマートIC(上り)'), true);
  assert.equal(isRestArea('せと赤津IC/PA(内回り)'), false);
  assert.equal(isRestArea('豊田JCT'), false);
  assert.equal(boardDistance(1840), '1.8km');
  assert.equal(boardDistance(2000), '2km');
  assert.equal(boardDistance(420), '400m');
  assert.equal(boardDistance(10), '50m');
});

test('板の出し始めは、その分かれ道へ続く高速の区間に入った所より前にしない', () => {
  // 入口ランプ（節点 1〜3）と途中の出口（30〜32）を東へずらし、入口から JCT（節点 4）までを 2 km より短くする
  const saved = { ...P };
  Object.assign(P, { 1: [3300, 0], 2: [3400, 60], 3: [3500, 100], 30: [4000, 100], 31: [4300, 40], 32: [4600, -200] });
  try {
    const g = graph();
    const svc = new RouteService(g, { nodes: N, edges: 0, files: {} as never }, 'http://x/');
    const plan = svc.plan(ll(0, 0), ll(6000, -5400), { cls: 'moto' })!;
    assert.deepEqual(plan.result.nodes.slice(0, 6), [0, 1, 2, 3, 30, 4], '入口から本線を通って JCT へ');
    const [jct] = highwayBoards(g, plan, new MotorwayIndex(mwJson(false)), F_MOTO);
    assert.equal(jct.node, 4);
    const entryAt = 3300; // 出発地（節点 0）から入口ランプの始め（節点 1）まで
    assert.ok(jct.at - 2000 < entryAt, `分かれ道まで 2 km 未満の配置になっていない: ${jct.at}`);
    assert.ok(Math.abs(jct.from - entryAt) < 10, `出し始め ${jct.from} が入口 ${entryAt} でない`); // 座標を 1e7 の整数にまるめた分の差がある
  } finally {
    for (const k of Object.keys(P)) delete P[Number(k)];
    Object.assign(P, saved);
  }
});
