// 警告の判定（src/alerts/engine.ts）の試験。原点（経度 137・緯度 35）のまわりの m 単位で地物を置く。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cameraAlerts, evaluate, inWindow, ruleApplies, type Cell, type Rule } from '../src/alerts/engine.ts';

const LON0 = 137;
const LAT0 = 35;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 110574;
const ll = (x: number, y: number): [number, number] => [LON0 + x / KX, LAT0 + y / KY];
const line = (...pts: [number, number][]) => pts.flatMap(([x, y]) => ll(x, y));
const pos = (x: number, y: number, heading: number | null, speedKmh = 30) => {
  const [lon, lat] = ll(x, y);
  return { lon, lat, heading, speedKmh };
};
const empty = (): Cell => ({ stop: [], spd: [], ow: [], cl: [], ts: [] });
const ALWAYS: Rule = { m: 7, w: null };
// 2026-12-10（木）12:00 日本時間
const NOON = new Date('2026-12-10T03:00:00Z');
const MOPED = 1;
const MOTO = 4;

test('制限速度: 進む向きとそろった近い区間。原付一種は 30 まで', () => {
  const c = empty();
  c.spd.push([50, 0, line([-200, 0], [200, 0])]); // 東西の道 50 km/h
  c.spd.push([40, 0, line([3, -200], [3, 200])]); // 南北の道 40 km/h（交差点付近で 3 m 横）
  // 東へ走る → 東西の道
  let e = evaluate([c], [ALWAYS], pos(0, 1, 90), MOTO, NOON);
  assert.equal(e.limitKmh, 50);
  // 北へ走る → 南北の道（東西の道の方が近くても向きが合わない）
  e = evaluate([c], [ALWAYS], pos(0, 1, 0), MOTO, NOON);
  assert.equal(e.limitKmh, 40);
  // 原付一種は 30
  e = evaluate([c], [ALWAYS], pos(0, 1, 90), MOPED, NOON);
  assert.equal(e.limitKmh, 30);
  assert.equal(e.signKmh, 50);
  // 道から 20 m 離れると無し
  e = evaluate([c], [ALWAYS], pos(-100, 20, 90), MOTO, NOON);
  assert.equal(e.limitKmh, null);
});

test('一時停止: 前方 80 m 以内で向きがそろったものだけ', () => {
  const c = empty();
  const [lon, lat] = ll(0, 50);
  c.stop.push([lon, lat, 0]); // 北へ進む車が止まる
  assert.deepEqual(
    evaluate([c], [], pos(0, 0, 0), MOTO, NOW()).alerts.map((a) => [a.kind, Math.round(a.dist)]),
    [['stop', 50]],
  );
  assert.equal(evaluate([c], [], pos(0, -40, 0), MOTO, NOW()).alerts.length, 0, '90 m 先は出さない');
  assert.equal(evaluate([c], [], pos(0, 100, 180), MOTO, NOW()).alerts.length, 0, '逆向きは出さない');
  assert.equal(evaluate([c], [], pos(-30, 50, 90), MOTO, NOW()).alerts.length, 0, '横切る道からは出さない');
  assert.equal(evaluate([c], [], pos(0, 60, 0), MOTO, NOW()).alerts.length, 0, '通り過ぎたら出さない');
  assert.equal(evaluate([c], [], pos(0, 0, null), MOTO, NOW()).alerts.length, 0, '向きが分からなければ出さない');
});

function NOW() {
  return NOON;
}

test('一方通行: 逆走と、前方の進入禁止', () => {
  const c = empty();
  c.ow.push([0, line([0, 0], [0, 100])]); // 北向きが禁止（座標は禁止の向きの順）
  const kinds = (x: number, y: number, h: number, cls = MOTO) =>
    evaluate([c], [ALWAYS], pos(x, y, h), cls, NOON).alerts.map((a) => a.kind);
  assert.deepEqual(kinds(1, 50, 0), ['wrongway']);
  assert.deepEqual(kinds(1, 50, 180), [], '通れる向き');
  assert.deepEqual(kinds(0, -30, 0), ['noentry'], '入口の 30 m 手前');
  assert.deepEqual(kinds(0, -60, 0), [], '入口の 60 m 手前は出さない');
  // 自動車だけの一方通行（原付は対象外）
  const cars: Rule = { m: 6, w: null };
  assert.deepEqual(evaluate([c], [cars], pos(1, 50, 0), MOPED, NOON).alerts, []);
  assert.deepEqual(evaluate([c], [cars], pos(1, 50, 0), MOTO, NOON).alerts.map((a) => a.kind), ['wrongway']);
});

test('通行止め: 時間の条件', () => {
  const c = empty();
  c.cl.push([0, '通禁', line([0, 0], [0, 100])]);
  const morning: Rule = { m: 7, w: [[700, 900, 0]] };
  const at = (iso: string) => evaluate([c], [morning], pos(0, -30, 0), MOTO, new Date(iso)).alerts.map((a) => a.kind);
  assert.deepEqual(at('2026-12-10T23:30:00Z'), ['closedAhead'], '日本時間 8:30');
  assert.deepEqual(at('2026-12-10T03:00:00Z'), [], '日本時間 12:00');
  assert.deepEqual(
    evaluate([c], [morning], pos(1, 40, 180), MOTO, new Date('2026-12-10T23:30:00Z')).alerts.map((a) => a.kind),
    ['closed'],
    '区間の上（どちら向きでも）',
  );
});

test('二段階右折: 原付一種だけ、入り方の向きで「確か」と「かも」', () => {
  const c = empty();
  const [lon, lat] = ll(0, 100);
  c.ts.push([lon, lat, [0], [90]]); // 北へ入ると確か、東へ入るとかも
  assert.deepEqual(evaluate([c], [], pos(0, 0, 0), MOPED, NOON).alerts.map((a) => a.kind), ['twostep']);
  assert.deepEqual(evaluate([c], [], pos(0, 0, 0), MOTO, NOON).alerts, [], '126cc 以上は出さない');
  assert.deepEqual(evaluate([c], [], pos(-100, 100, 90), MOPED, NOON).alerts.map((a) => a.kind), ['twostepMaybe']);
  assert.deepEqual(evaluate([c], [], pos(0, 200, 180), MOPED, NOON).alerts, [], '南へ入るのは対象外');
});

test('時間の窓: 日付をまたぐ・曜日・祝日', () => {
  // 21:00〜6:00 毎日
  assert.equal(inWindow([2100, 600, 0], new Date('2026-12-10T13:00:00Z')), true); // 22:00
  assert.equal(inWindow([2100, 600, 0], new Date('2026-12-10T20:00:00Z')), true); // 翌 5:00
  assert.equal(inWindow([2100, 600, 0], new Date('2026-12-10T03:00:00Z')), false); // 12:00
  // 土曜 23:00〜日曜 5:00（曜日コードは開始の日の 4=土曜）
  assert.equal(inWindow([2300, 500, 4], new Date('2026-12-12T14:30:00Z')), true); // 土 23:30
  assert.equal(inWindow([2300, 500, 4], new Date('2026-12-12T19:00:00Z')), true); // 日 4:00
  assert.equal(inWindow([2300, 500, 4], new Date('2026-12-13T19:00:00Z')), false); // 月 4:00
  // 日曜・休日（3）: 2026-11-23（月）勤労感謝の日
  assert.equal(inWindow([0, 2400, 3], new Date('2026-11-23T03:00:00Z')), true);
  assert.equal(inWindow([0, 2400, 3], new Date('2026-11-24T03:00:00Z')), false);
  // 除外の窓: 日曜・休日を除く
  const r: Rule = { m: 7, w: null, x: [[0, 2400, 3, 7]] };
  assert.equal(ruleApplies(r, MOTO, new Date('2026-11-23T03:00:00Z')), false);
  assert.equal(ruleApplies(r, MOTO, new Date('2026-11-24T03:00:00Z')), true);
});

test('速度取締機: 進む向きの前方 300 m 以内・横 25 m 以内だけ、近い順', () => {
  const e5 = (x: number, y: number): [number, number] => {
    const [lon, lat] = ll(x, y);
    return [Math.round(lon * 1e5), Math.round(lat * 1e5)];
  };
  const cams = [e5(0, 200), e5(0, 120), e5(0, -50), e5(40, 150), e5(0, 340), e5(10, 280)];
  const got = cameraAlerts(cams, pos(0, 0, 0));
  assert.deepEqual(
    got.map((a) => [a.kind, Math.round(a.dist / 10) * 10]),
    [
      ['camera', 120],
      ['camera', 200],
      ['camera', 280],
    ],
    '後ろ・横 40 m・340 m 先は出さない',
  );
  assert.ok(got.every((a) => a.id.startsWith('cam:')));
  assert.deepEqual(cameraAlerts(cams, pos(0, 0, null)), [], '止まっている（向きが無い）ときは出さない');
  assert.deepEqual(cameraAlerts(cams, pos(0, 0, 180)).length, 1, '南へ進むと後ろの 50 m だけが前方');
});

test('高架の上下: 今の道が高速か分かるときは、その種類の速度の線だけ。高速の上では一般道の一時停止を出さない', () => {
  const c = empty();
  c.spd.push([60, 0, line([-200, 0], [200, 0]), 1]); // 高架の高速 60 km/h
  c.spd.push([40, 0, line([-200, 4], [200, 4]), 0]); // 真下の一般道 40 km/h（4 m ずれ）
  const [lon, lat] = ll(50, 4);
  c.stop.push([lon, lat, 90]); // 一般道の一時停止（東へ進む車が止まる）
  const at = (onMw: boolean | null) => evaluate([c], [ALWAYS], pos(0, 3, 90), MOTO, NOON, null, onMw);
  assert.equal(at(true).limitKmh, 60, '高速の上: 一般道の線の方が近くても高速の線');
  assert.equal(at(false).limitKmh, 40, '一般道の上');
  assert.equal(at(null).limitKmh, 40, '分からないときは今までどおり近い線');
  assert.deepEqual(at(true).alerts.map((a) => a.kind), [], '高速の上では一般道の一時停止を出さない');
  assert.deepEqual(at(false).alerts.map((a) => a.kind), ['stop']);
  // 古いデータ（印なし）はどちらの道でも使う
  const old = empty();
  old.spd.push([50, 0, line([-200, 0], [200, 0])]);
  assert.equal(evaluate([old], [ALWAYS], pos(0, 1, 90), MOTO, NOON, null, true).limitKmh, 50);
  assert.equal(evaluate([old], [ALWAYS], pos(0, 1, 90), MOTO, NOON, null, false).limitKmh, 50);
});
