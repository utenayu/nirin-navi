// 取締りの対象エリアの判定（src/alerts/police.ts）の試験。原点（経度 137・緯度 35）のまわりに m 単位で置く。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inWindows, jstDate, pickPolice, PoliceAnnouncer, PoliceIndex, policeBadge, policeBadgeLines, policePhrase, type PoliceJson } from '../src/alerts/police.ts';

const LON0 = 137;
const LAT0 = 35;
const KX = 111320 * Math.cos((LAT0 * Math.PI) / 180);
const KY = 110574;
const e5 = (x: number, y: number) => [Math.round((LON0 + x / KX) * 1e5), Math.round((LAT0 + y / KY) * 1e5)];
const ll = (x: number, y: number): [number, number] => [LON0 + x / KX, LAT0 + y / KY];
// 2026-12-11 の日本時間 hh:mm
const at = (hh: number, mm = 0, day = 11) => new Date(Date.UTC(2026, 11, day, hh - 9, mm));

const data: PoliceJson = {
  version: 't',
  source: [],
  areas: [{ name: '四角の市', rings: [[...e5(2000, 2000), ...e5(3000, 2000), ...e5(3000, 3000), ...e5(2000, 3000), ...e5(2000, 2000)]] }],
  items: [
    { t: '指針', st: '甲', route: '甲線', where: '甲町地内', kmh: '60', time: [[1500, 1700]], school: false, lines: [[...e5(-500, 0), ...e5(500, 0)]] },
    { t: '指針', st: '乙', route: '市道', where: '四角の市', kmh: '30', time: null, school: true, areas: [0] },
    { t: '指針', st: '丙', route: '市道', where: '丙町地内', kmh: '40', time: [[2300, 200]], school: false, zone: [...e5(-3000, -3000), 300] as [number, number, number] },
    { t: '可搬', st: '', route: '国道1号', where: '江南市内', kmh: '', time: null, school: false, date: '2026-12-11', areas: [0] },
    { t: '可搬', st: '', route: '', where: '江南市内', kmh: '', time: null, school: false, date: '2026-12-12', areas: [0] },
  ],
};
const P = new PoliceIndex(data);
const ids = (h: { i: number }[]) => h.map((x) => x.i).sort();

test('線から 25 m 以内だけ・市区町村の中・町の円の中・可搬式は今日の分だけ', () => {
  assert.deepEqual(ids(P.hits(...ll(100, 20), at(10))), [0], '線から 20 m');
  assert.deepEqual(ids(P.hits(...ll(100, 30), at(10))), [], '線から 30 m');
  assert.deepEqual(ids(P.hits(...ll(600, 0), at(10))), [], '線の先 100 m');
  assert.deepEqual(ids(P.hits(...ll(2500, 2500), at(10))), [1, 3], '市の中（今日の可搬式だけ。明日の分は出ない）');
  assert.deepEqual(ids(P.hits(...ll(2500, 2500), at(10, 0, 12))), [1, 4], '翌日は翌日の分');
  assert.deepEqual(ids(P.hits(...ll(-3000, -2750), at(10))), [2], '町の円の中（中心から 250 m）');
  assert.deepEqual(ids(P.hits(...ll(-3000, -2650), at(10))), [], '町の円の外（350 m）');
});

test('高速の行は高速の上だけ、一般道の行は高速の上では出さない（高架の上下）。高速を走れない区分には高速の行を出さない', () => {
  const d: PoliceJson = {
    ...data,
    items: [
      { t: '指針', st: '高速道路交通警察隊', route: '名古屋高速道路', where: '環状線', kmh: '60', time: null, school: false, lines: [[...e5(-500, 0), ...e5(500, 0)]] },
      { t: '指針', st: '北', route: '国道41号', where: '黒川地内', kmh: '60', time: null, school: false, lines: [[...e5(-500, 5), ...e5(500, 5)]] },
    ],
  };
  const Q = new PoliceIndex(d);
  const here = ll(0, 0);
  assert.deepEqual(ids(Q.hits(...here, at(10))), [0, 1], '道が見分けられないときは両方');
  assert.deepEqual(ids(Q.hits(...here, at(10), { motorway: true, canMotorway: true })), [0], '高速の上');
  assert.deepEqual(ids(Q.hits(...here, at(10), { motorway: false, canMotorway: true })), [1], '高架の下の一般道');
  assert.deepEqual(ids(Q.hits(...here, at(10), { motorway: null, canMotorway: false })), [1], '原付は高速の行を出さない');
});

test('重点取締時間帯（日をまたぐ時間帯も）と、日本時間の日付', () => {
  assert.equal(inWindows([[1500, 1700]], at(15, 30)), true);
  assert.equal(inWindows([[1500, 1700]], at(17, 0)), false);
  assert.equal(inWindows([[2300, 200]], at(1, 0)), true);
  assert.equal(inWindows([[2300, 200]], at(12, 0)), false);
  assert.equal(jstDate(new Date(Date.UTC(2026, 11, 10, 15, 30))), '2026-12-11', 'UTC の 15:30 は日本の翌日 0:30');
  const h = P.hits(...ll(0, 0), at(16));
  assert.equal(h[0].inTime, true);
  assert.equal(P.hits(...ll(0, 0), at(10))[0].inTime, false);
});

test('入ったときだけ話し、出て 2 分たてばまた話す。同じ回は 2 つまで', () => {
  const a = new PoliceAnnouncer();
  const inside = P.hits(...ll(0, 0), at(16));
  assert.deepEqual(a.update(inside, 0), ['甲線は、速度取締りの重点路線です。制限速度は60キロ。今は重点取締りの時間帯です']);
  assert.deepEqual(a.update(inside, 1000), [], '中にいる間は話さない');
  assert.deepEqual(a.update([], 2000), []);
  assert.deepEqual(a.update(inside, 60000), [], '1 分で戻ってもまだ話さない');
  assert.deepEqual(a.update([], 61000), []);
  assert.equal(a.update(inside, 200000).length, 1, '2 分以上たって入り直した');
  const city = P.hits(...ll(2500, 2500), at(10));
  const b = new PoliceAnnouncer();
  assert.deepEqual(b.update(city, 0), [
    '今日は、江南市内の国道1号で、可搬式オービスの実施予定があります',
    '市道は、速度取締りの重点エリアです。制限速度は30キロ。登下校の時間帯は特に注意してください',
  ]);
});

test('時間外の言葉とマークの文', () => {
  const h = P.hits(...ll(0, 0), at(10))[0];
  assert.equal(policePhrase(h), '甲線は、速度取締りの重点路線です。制限速度は60キロ。重点の時間は、15時から17時です');
  assert.equal(policeBadge(h), '取締り重点 甲線 60km/h 15:00-17:00');
  // 今の道の制限速度が分かるときは、札も言葉も道路の標識の値にそろえる（札と標識の数を食い違わせない）
  assert.deepEqual(policeBadgeLines(h, 50), ['取締り重点 甲線', '50km/h 15:00-17:00']);
  assert.equal(policePhrase(h, 50), '甲線は、速度取締りの重点路線です。制限速度は50キロ。重点の時間は、15時から17時です');
  const k = P.hits(...ll(2500, 2500), at(10)).find((x) => x.item.t === '可搬')!;
  assert.equal(policeBadge(k), '可搬式オービス予定 江南市内 国道1号');
});

test('線の項目は進む向きに沿うときだけ（交差点で横切る路線は拾わない）', () => {
  const here = ll(0, 10); // 東西の甲線から 10 m
  const road = (heading: number | null) => ({ motorway: null, canMotorway: true, heading });
  assert.deepEqual(ids(P.hits(...here, at(10), road(90))), [0], '東へ（線に沿う）');
  assert.deepEqual(ids(P.hits(...here, at(10), road(250))), [0], '西南西へ（20 度ずれ・逆向きでも沿う）');
  assert.deepEqual(ids(P.hits(...here, at(10), road(0))), [], '北へ（横切る）');
  assert.deepEqual(ids(P.hits(...here, at(10), road(140))), [], '50 度ずれ');
  assert.deepEqual(ids(P.hits(...here, at(10), road(null))), [0], '向きが分からないときは絞らない');
  assert.equal(Math.round(P.hits(...here, at(10), road(90))[0].dist ?? -1), 10, '線までの距離');
});

test('知らせるのは今の道に合う 1 件だけ: 線 → 可搬式 → 速度の合うエリア・円', () => {
  const d: PoliceJson = {
    version: 't',
    source: [],
    areas: [{ name: '市', rings: [[...e5(-1000, -1000), ...e5(1000, -1000), ...e5(1000, 1000), ...e5(-1000, 1000), ...e5(-1000, -1000)]] }],
    items: [
      { t: '指針', st: '甲', route: '甲線', where: '', kmh: '60', time: [[1500, 1700]], school: false, lines: [[...e5(-500, 0), ...e5(500, 0)]] },
      { t: '指針', st: '乙', route: '乙線', where: '', kmh: '40', time: null, school: false, zone: [...e5(0, 0), 500] as [number, number, number] },
      { t: '指針', st: '丙', route: '丙線', where: '', kmh: '50', time: null, school: false, zone: [...e5(0, 0), 500] as [number, number, number] },
      { t: '可搬', st: '', route: '', where: '市内', kmh: '', time: null, school: false, date: '2026-12-11', areas: [0] },
    ],
  };
  const Q = new PoliceIndex(d);
  const road = (heading: number) => ({ motorway: null, canMotorway: true, heading });
  const along = Q.hits(...ll(0, 5), at(10), road(90));
  assert.deepEqual(ids(along), [0, 1, 2, 3], '4 つとも当たる');
  assert.equal(pickPolice(along, 50)?.i, 0, '沿っている線の項目');
  const cross = Q.hits(...ll(0, 5), at(10), road(0)); // 甲線を横切る
  assert.deepEqual(ids(cross), [1, 2, 3]);
  assert.equal(pickPolice(cross, 50)?.i, 3, '線が無ければ今日の可搬式');
  const zones = cross.filter((h) => h.item.t !== '可搬');
  assert.equal(pickPolice(zones, 50)?.i, 2, '今の道が 50 キロなら 50 の項目（丙線）');
  assert.equal(pickPolice(zones, 40)?.i, 1, '40 キロなら 40 の項目（乙線）');
  assert.equal(pickPolice(zones, 60), null, '速度の合う項目が無ければ出さない');
  assert.equal(pickPolice(zones, null)?.i, 1, '制限速度が分からなければ番号の小さい方');
  assert.equal(pickPolice([], 50), null);
});
