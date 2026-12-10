// 信号機を道順に沿って数える（src/route/signals.ts）と「2つ目の信号を左です」の案内（guide.ts）の試験。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cumulative, Guide, turnPhrase, type Maneuver } from '../src/route/guide.ts';
import type { Plan } from '../src/route/service.ts';
import { SignalIndex, signalNo, signalsAlong } from '../src/route/signals.ts';

const R = 6371008.8;
const RAD = Math.PI / 180;
const LON0 = 137.0;
const LAT0 = 35.0;
const MX = 1 / (Math.cos(LAT0 * RAD) * RAD * R); // 東へ 1 m の経度
const MY = 1 / (RAD * R); // 北へ 1 m の緯度

// 道順: 東へ 1500 m 進み、左（北）へ曲がって 300 m
const coords: [number, number][] = [
  [LON0, LAT0],
  [LON0 + 1500 * MX, LAT0],
  [LON0 + 1500 * MX, LAT0 + 300 * MY],
];
/** 1 本目の道の d m 地点から北へ side m ずれた点 */
const east = (d: number, side = 0): [number, number] => [LON0 + d * MX, LAT0 + side * MY];

const e5 = (p: [number, number]) => [Math.round(p[0] * 1e5), Math.round(p[1] * 1e5)];
const points: [number, number][] = [
  east(300), // 1 つ目
  east(700),
  east(712), // 同じ交差点の別の点（12 m 先）→ 1 つに数える
  east(1000, 8), // 道順から 8 m → 拾う
  east(1200, 25), // 道順から 25 m（並んだ別の道）→ 拾わない
  east(1350),
  east(1500), // 曲がる交差点
  [LON0 + 1500 * MX, LAT0 + 10 * MY], // 曲がった先の道の上（同じ交差点）
];
const idx = new SignalIndex({ version: 't', signals: points.flatMap(e5) });

function plan(detailed: boolean): Plan {
  return { result: {} as never, from: coords[0], to: coords[2], coords, nodeAt: [0, 1, 2], detailed, meters: 1800, seconds: 216 };
}

test('信号機: 道順の近くだけを拾い、同じ交差点の点は 1 つにする', () => {
  assert.equal(idx.size, 8);
  const sig = signalsAlong(coords, cumulative(coords), idx);
  assert.equal(sig.length, 5, `拾った位置 ${sig.map((v) => v.toFixed(0)).join(',')}`);
  const want = [300, 700, 1000, 1350, 1500];
  sig.forEach((v, i) => assert.ok(Math.abs(v - want[i]) < 3, `${i}: ${v} と ${want[i]}`));
});

test('信号機: 曲がる交差点までの数（1〜3 だけ・曲がる所に信号が無ければ言わない）', () => {
  const sig = [300, 700, 1000, 1350, 1500];
  assert.equal(signalNo(sig, 0, 1500), null); // 5 個目は言わない
  assert.equal(signalNo(sig, 350, 1500), null); // 700・1000・1350・1500 の 4 個目
  assert.equal(signalNo(sig, 750, 1500), 3);
  assert.equal(signalNo(sig, 1200, 1500), 2);
  assert.equal(signalNo(sig, 1400, 1500), 1);
  assert.equal(signalNo(sig, 1400, 1520), 1); // 曲がる地点から 30 m 以内の信号は同じ交差点
  assert.equal(signalNo(sig, 0, 1200), null); // 曲がる所に信号が無い
  assert.equal(signalNo(sig, 1500, 1500), null); // もう通った
  assert.equal(signalNo([], 0, 1500), null);
});

test('信号機: 言い方（二段階右折・高速・Uターン）', () => {
  const m = (o: Partial<Maneuver>): Maneuver => ({ at: 0, lon: 0, lat: 0, kind: 'right', ...o });
  assert.equal(turnPhrase(m({}), 1), '次の信号を右です');
  assert.equal(turnPhrase(m({ kind: 'slightLeft' }), 3), '3つ目の信号を斜め左です');
  assert.equal(turnPhrase(m({ twostep: 'sure' }), 2), '2つ目の信号を右、二段階右折です');
  assert.equal(turnPhrase(m({ twostep: 'maybe' }), 2), '2つ目の信号を右です。二段階右折の標識に注意してください');
  assert.equal(turnPhrase(m({ kind: 'uturn' }), 2), 'Uターンです');
  assert.equal(turnPhrase(m({}), null), '右です');
});

/** 1 本目の道を 10 m ずつ進み、話した言葉と最後の状態を返す */
function drive(g: Guide, from: number, to: number) {
  const said: string[] = [];
  let last = null;
  for (let d = from; d <= to; d += 10) {
    const p = east(d);
    const { state, speeches } = g.update(p[0], p[1], 5, 20);
    said.push(...speeches.map((s) => s.text));
    last = state;
  }
  return { said, last: last! };
}

test('案内: 300 m 手前で「2つ目の信号を左です」と言い、札の数も出す', () => {
  const p = plan(true);
  const items: Maneuver[] = [
    { at: 1500, lon: coords[1][0], lat: coords[1][1], kind: 'left' },
    { at: 1800, lon: coords[2][0], lat: coords[2][1], kind: 'arrive' },
  ];
  const sig = signalsAlong(p.coords, cumulative(p.coords), idx);
  const g = new Guide(p, items, null, sig);
  const a = drive(g, 1000, 1190);
  assert.deepEqual(a.said, []);
  assert.equal(a.last.signalNo, 2); // 1190 m: 1350 と 1500 の 2 つ
  const b = drive(g, 1200, 1300);
  assert.deepEqual(b.said, ['300メートル先、2つ目の信号を左です']);
  const c = drive(g, 1360, 1370);
  assert.equal(c.last.signalNo, 1);
  // 線の形がまだ無い経路では数えない
  const g2 = new Guide(plan(false), items, null, sig);
  const d = drive(g2, 1200, 1210);
  assert.deepEqual(d.said, ['300メートル先、左です']);
  assert.equal(d.last.signalNo, null);
});
