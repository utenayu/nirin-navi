// 住所・名前の検索（src/search）の試験。作り物の小さな索引で確かめる。
// 実行方法: cd web && npm test

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AddressIndex, type TownsIndex } from '../src/search/address.ts';
import { NameIndex, type NamesFile } from '../src/search/names.ts';
import { kanjiToNumber, numberToKanji, searchKey, toHalf } from '../src/search/normalize.ts';

test('文字のそろえ方', () => {
  assert.equal(toHalf('栄３－５－１'), '栄3-5-1');
  assert.equal(toHalf('名古屋市 中区　栄3‐5'), '名古屋市中区栄3-5');
  assert.equal(toHalf('センター'), 'センター'); // カタカナの後の長音は残す
  assert.equal(searchKey('ＥＮＥＯＳ'), 'eneos');
  assert.equal(searchKey('エネオス'), 'えねおす');
  assert.equal(kanjiToNumber('二十一'), 21);
  assert.equal(kanjiToNumber('十'), 10);
  assert.equal(kanjiToNumber('百五'), 105);
  assert.ok(Number.isNaN(kanjiToNumber('栄')));
  assert.equal(numberToKanji(3), '三');
  assert.equal(numberToKanji(10), '十');
  assert.equal(numberToKanji(21), '二十一');
});

const TOWNS: TownsIndex = {
  version: 't',
  source: '位置参照情報',
  cities: [
    ['23106', '名古屋市中区', 13690000, 3516000, 3],
    ['23202', '岡崎市', 13718000, 3495000, 0],
    ['23219', '一宮市', 13680000, 3530000, 1],
    ['23302', '愛知郡東郷町', 13705000, 3509000, 0],
    ['23211', '豊田市', 13716000, 3505000, 2],
  ],
  towns: [
    [0, '栄三丁目', 13690600, 3516600],
    [2, '栄三丁目', 13679900, 3530200],
    [2, '栄', 13679000, 3530000],
    [4, 'トヨタ町', 13716000, 3505100],
    [4, '加納町 栗島', 13716000, 3516100],
  ],
};
const BLOCKS: Record<string, unknown> = {
  'c/23106.json': { t: { 栄三丁目: [['4', 13690700, 3516800], ['5', 13690759, 3516838], ['10', 13690800, 3516900]] } },
  'c/23219.json': { t: { 栄三丁目: [['5', 13679950, 3530273]] } },
  'c/23211.json': { t: { トヨタ町: [['1', 13716057, 3505166]], '加納町 栗島': [['35第4', 13715995, 3516109]] } },
};
const fetched: string[] = [];
globalThis.fetch = (async (url: string) => {
  const key = String(url).replace('base/', '');
  fetched.push(key);
  if (!(key in BLOCKS)) return { ok: false, status: 404, json: async () => ({}) } as Response;
  return { ok: true, status: 200, json: async () => BLOCKS[key] } as Response;
}) as typeof fetch;

test('住所: いろいろな書き方', async () => {
  const idx = new AddressIndex(TOWNS, 'base/');
  const one = async (q: string) => (await idx.search(q, 5)).map((h) => `${h.label}|${h.level}|${h.note ?? ''}`);
  assert.deepEqual(await one('名古屋市中区栄3-5-1'), ['名古屋市中区栄三丁目5番|block|']);
  assert.deepEqual(await one('中区栄三丁目5番1号'), ['名古屋市中区栄三丁目5番|block|']);
  assert.deepEqual(await one('愛知県名古屋市中区栄３－５'), ['名古屋市中区栄三丁目5番|block|']);
  assert.deepEqual(await one('〒460-0008 名古屋市中区栄3丁目5'), ['名古屋市中区栄三丁目5番|block|']);
  assert.deepEqual(await one('名古屋市栄3'), ['名古屋市中区栄三丁目|town|']); // 区を書かない
  // 市を書かないと、同じ町字の市が全部出る。「一宮市栄」より「栄三丁目」を先に当てる
  assert.deepEqual(await one('栄3-5'), ['名古屋市中区栄三丁目5番|block|', '一宮市栄三丁目5番|block|']);
  assert.deepEqual(await one('豊田市トヨタ町1'), ['豊田市トヨタ町1番|block|']);
  assert.deepEqual(await one('豊田市加納町栗島35第4'), ['豊田市加納町栗島35第4番|block|']); // 数字だけでない番号
  assert.deepEqual(await one('名古屋市中区栄3-6'), ['名古屋市中区栄三丁目5番|block|6番が無いので近い番号']);
  assert.deepEqual(await one('岡崎市'), ['岡崎市|city|']);
  assert.deepEqual(await one('東郷町'), ['愛知郡東郷町|city|']); // 郡を書かない
  assert.deepEqual(await one('あいうえお'), []);
});

test('住所: 街区のファイルが読めないときは町の中心', async () => {
  const idx = new AddressIndex({ ...TOWNS, cities: TOWNS.cities.map((c) => (c[0] === '23106' ? ['99999', c[1], c[2], c[3], c[4]] : c)) as TownsIndex['cities'] }, 'base/');
  const r = await idx.search('名古屋市中区栄3-5');
  assert.equal(r.length, 1);
  assert.equal(r[0].level, 'town');
  assert.equal(r[0].note, '番地を読めないので町の中心');
  // 読めなかったファイルはもう一度取りに行く（覚えたままにしない）
  const before = fetched.filter((k) => k === 'c/99999.json').length;
  await idx.search('名古屋市中区栄3-5');
  assert.equal(fetched.filter((k) => k === 'c/99999.json').length, before + 1);
});

const NAMES: NamesFile = {
  version: 't',
  kinds: ['駅', '地名', '役所', '病院', '学校', '観光', '公園', '店', '飲食', '給油', '駐車場', '施設'],
  items: [
    ['名古屋', 0, 13688150, 3517090, 'なごや'],
    ['名古屋駅バスターミナル', 11, 13688200, 3517200, ''], // バスの乗り場は「施設」（駅を付けない）
    ['ローソン', 7, 13690000, 3517000, ''],
    ['ローソン', 7, 13688200, 3517100, ''],
    ['トヨタ博物館', 5, 13710000, 3517500, ''],
    ['トヨタ博物館', 5, 13710050, 3517520, ''], // 50 m 離れた同じ名前（建物の形）
    ['エネオス', 9, 13689000, 3517000, ''],
    ['ENEOS', 9, 13689500, 3517000, ''],
  ],
};

test('名前: 並べ方・駅・重なり', () => {
  const idx = new NameIndex(NAMES);
  const here = { lon: 136.8815, lat: 35.1709 };
  const names = (q: string) => idx.search(q, here, 5).map((h) => h.name);
  assert.deepEqual(names('名古屋駅'), ['名古屋駅', '名古屋駅バスターミナル']); // 駅は「〜駅」で完全一致
  assert.deepEqual(names('なごや'), ['名古屋駅']); // 読み
  const law = idx.search('ローソン', here, 5);
  assert.equal(law.length, 2);
  assert.ok((law[0].meters ?? 0) < (law[1].meters ?? 0), '近い順');
  assert.deepEqual(names('トヨタ博物館'), ['トヨタ博物館']); // 300 m 以内の同じ名前は 1 つ
  assert.deepEqual(names('ｅｎｅｏｓ'), ['ENEOS']);
  assert.deepEqual(names('えねおす'), ['エネオス']);
  assert.deepEqual(names(''), []);
});
