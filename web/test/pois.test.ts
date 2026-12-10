// 地図の印（src/map/pois.ts）の試験。pois.json の項目ごとの種類の番号と、札に出す説明を確かめる。
// 実行方法: cd web && npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CAMERA_KIND, PARKING_KIND, POI_KIND_NAME, poisToGeoJSON, signalsToGeoJSON } from '../src/map/pois.ts';

test('信号機: 平らな並び [経度e5, 緯度e5, …] を点にする', () => {
  const g = signalsToGeoJSON({ version: 't', signals: [13700000, 3500000, 13701000, 3507100] });
  assert.deepEqual(
    g.features.map((f) => f.geometry.coordinates),
    [[137, 35], [137.01, 35.071]],
  );
});

test('コンビニ・ガソリンは items、速度取締機は種類 2、バイク駐車場は種類 3 で説明つき', () => {
  const g = poisToGeoJSON({
    version: 't',
    kinds: ['コンビニ', 'ガソリン'],
    items: [[0, 13700000, 3500000, 'ローソン'], [1, 13701000, 3501000, '']],
    cameras: [[13702000, 3502000]],
    parking: [[13703000, 3503000, '栄バイク駐車場', '有料・30台・24時間']],
  });
  const p = g.features.map((f) => [f.properties.k, f.properties.name, f.properties.info, f.properties.icon, ...f.geometry.coordinates]);
  assert.deepEqual(p, [
    [0, 'ローソン', '', 'go2-conveni', 137, 35],
    [1, '', '', 'go2-fuel', 137.01, 35.01],
    [CAMERA_KIND, '', '', 'go2-camera', 137.02, 35.02],
    [PARKING_KIND, '栄バイク駐車場', '有料・30台・24時間', 'go2-moto-parking', 137.03, 35.03],
  ]);
  assert.equal(POI_KIND_NAME[PARKING_KIND], 'バイク駐車場');
  // 番号は重ならない
  assert.deepEqual(g.features.map((f) => f.id), [0, 1, 2, 3]);
});

test('parking・cameras が無い古い pois.json でも読める', () => {
  const g = poisToGeoJSON({ version: 't', kinds: ['コンビニ', 'ガソリン'], items: [[0, 13700000, 3500000, 'A']] });
  assert.equal(g.features.length, 1);
});
