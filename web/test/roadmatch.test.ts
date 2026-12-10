// 道路網で今の区間を見分ける（src/alerts/roadmatch.ts）試験。中央分離帯のある道路を模した小さな道路網で確かめる。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { RoadMatcher } from '../src/alerts/roadmatch.ts';
import { F_MOPED, F_MOTO, F_MOTORWAY, F_REVERSED, F_SMALL, type Graph } from '../src/route/graph.ts';

const ALL = F_MOPED | F_SMALL | F_MOTO;
const LON0 = 136.9;
const LAT0 = 35.17;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 111195;
/** 原点からの東・北の m を 1e-7 度の整数に。 */
const P = (e: number, n: number): [number, number] => [Math.round((LON0 + e / KX) * 1e7), Math.round((LAT0 + n / KY) * 1e7)];
const ll = (e: number, n: number) => ({ lon: LON0 + e / KX, lat: LAT0 + n / KY });

/**
 * 節点: 0 西側の南端(0,0) 1 西側の北端(0,200) 2 東側の北端(12,200) 3 東側の南端(12,0) 4 北の先(0,400) 5 横の道の先(200,200)
 * 区間: 0 = 0→1（西側・北行きだけ） 1 = 2→3（東側・南行きだけ） 2 = 1→4（両方向） 3 = 1→5（両方向）
 */
function divided(): Graph {
  const nodes = [P(0, 0), P(0, 200), P(12, 200), P(12, 0), P(0, 400), P(200, 200)];
  const segs: [number, number][] = [[0, 1], [2, 3], [1, 4], [1, 5]];
  // 区間の形: 両端と真ん中の 3 点
  const shapeLon: number[] = [];
  const shapeLat: number[] = [];
  const segFirst: number[] = [];
  const segLast: number[] = [];
  for (const [a, b] of segs) {
    segFirst.push(shapeLon.length);
    for (const t of [0, 0.5, 1]) {
      shapeLon.push(Math.round(nodes[a][0] + (nodes[b][0] - nodes[a][0]) * t));
      shapeLat.push(Math.round(nodes[a][1] + (nodes[b][1] - nodes[a][1]) * t));
    }
    segLast.push(shapeLon.length - 1);
  }
  // 辺: [出発, 到着, 区間, 逆順か]
  const edges: [number, number, number, boolean][] = [
    [0, 1, 0, false],
    [2, 3, 1, false],
    [1, 4, 2, false], [4, 1, 2, true],
    [1, 5, 3, false], [5, 1, 3, true],
  ];
  edges.sort((x, y) => x[0] - y[0]);
  const csrOffset = new Uint32Array(nodes.length + 1);
  for (const [u] of edges) csrOffset[u + 1]++;
  for (let i = 0; i < nodes.length; i++) csrOffset[i + 1] += csrOffset[i];
  return {
    meta: {} as Graph['meta'],
    nodeLon: Int32Array.from(nodes.map((n) => n[0])),
    nodeLat: Int32Array.from(nodes.map((n) => n[1])),
    csrOffset,
    edgeTo: Uint32Array.from(edges.map((e) => e[1])),
    edgeLenDm: new Uint32Array(edges.length).fill(2000),
    edgeFlags: Uint16Array.from(edges.map((e) => ALL | (e[3] ? F_REVERSED : 0))),
    edgeSpeed: new Uint8Array(edges.length).fill(30),
    edgeSeg: Uint32Array.from(edges.map((e) => e[2])),
    segFirst: Uint32Array.from(segFirst),
    segLast: Uint32Array.from(segLast),
    shapeLon: Int32Array.from(shapeLon),
    shapeLat: Int32Array.from(shapeLat),
  };
}

test('中央分離帯: 自分の車線を走っていれば、反対車線の一方通行で逆走にしない', () => {
  const rm = new RoadMatcher(divided());
  const bits = new Uint8Array(4);
  bits[1] = 2; // 東側は北向き（形の逆順）が通れない
  // 西側を北へ。GPS が東へ 7 m ずれても（東側まで 5 m）、OSM で通れる向きの西側を選ぶ
  for (const e of [0, 2, 7]) {
    rm.reset();
    let last = null;
    for (let n = 20; n <= 120; n += 10) last = rm.match(ll(e, n).lon, ll(e, n).lat, 0, 5);
    assert.equal(last?.seg, 0, `東へ ${e} m`);
    assert.equal(last?.dir, 1);
    assert.deepEqual(rm.alerts(last, bits), [], `東へ ${e} m`);
  }
  // 東側を北へ走る（本当の逆走）
  rm.reset();
  let m = null;
  for (let n = 20; n <= 120; n += 10) m = rm.match(ll(12, n).lon, ll(12, n).lat, 0, 5);
  assert.equal(m?.seg, 1);
  assert.equal(m?.dir, -1);
  assert.deepEqual(rm.alerts(m, bits).map((a) => a.kind), ['wrongway']);
  // 東側を南へ走るのは通れる向き
  rm.reset();
  m = rm.match(ll(12, 100).lon, ll(12, 100).lat, 180, 5);
  assert.equal(m?.seg, 1);
  assert.deepEqual(rm.alerts(m, bits), []);
});

test('高速の区間の見分け（取締りで高架の上下を取り違えないため）', () => {
  const g = divided();
  for (let e = 0; e < g.edgeSeg.length; e++) if (g.edgeSeg[e] === 3) g.edgeFlags[e] |= F_MOTORWAY;
  const rm = new RoadMatcher(g);
  assert.deepEqual([0, 1, 2, 3].map((s) => rm.isMotorway(s)), [false, false, false, true]);
});

test('進入禁止: まっすぐ先の区間が禁止なら出し、横の道だけが禁止なら出さない', () => {
  const rm = new RoadMatcher(divided());
  const at = (n: number) => {
    rm.reset();
    return rm.match(ll(0, n).lon, ll(0, n).lat, 0, 5);
  };
  // まっすぐ先（区間 2）の北向き（形の順）が禁止
  const straight = new Uint8Array(4);
  straight[2] = 1;
  const a = rm.alerts(at(170), straight);
  assert.deepEqual(a.map((x) => x.kind), ['noentry']);
  assert.ok(Math.abs(a[0].dist - 30) < 1, `残り 30 m: ${a[0].dist}`);
  // 遠い（交差点まで 100 m）ときはまだ出さない
  assert.deepEqual(rm.alerts(at(100), straight), []);
  // 横の道（区間 3、東向き＝形の順）だけが禁止: まっすぐ進むので出さない
  const side = new Uint8Array(4);
  side[3] = 1;
  assert.deepEqual(rm.alerts(at(170), side), []);
});

test('向きが分からない（止まっている）ときは前の結果を使い、遠い道には合わせない', () => {
  const rm = new RoadMatcher(divided());
  const m = rm.match(ll(0, 100).lon, ll(0, 100).lat, 0, 5);
  assert.equal(m?.seg, 0);
  assert.equal(rm.match(ll(0, 100).lon, ll(0, 100).lat, null, 5)?.seg, 0);
  // 道から 60 m 離れた所（GPS の誤差 5 m）では合わせない
  rm.reset();
  assert.equal(rm.match(ll(-60, 100).lon, ll(-60, 100).lat, 0, 5), null);
  // 進む向きが道と直角なら合わせない
  assert.equal(rm.match(ll(0, 100).lon, ll(0, 100).lat, 90, 5), null);
});
