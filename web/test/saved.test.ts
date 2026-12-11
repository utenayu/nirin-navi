// 保存した場所・ルート（src/app/saved.ts）の試験。
// 実行方法: cd web && npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  addPlace, addRoute, loadPlaces, loadRoutes, MAX_PLACES, moveVia, PLACES_KEY, removePlace, removeRoute, routeName, ROUTES_KEY, samePlace, store,
} from '../src/app/saved.ts';

/** localStorage の代わり（容量切れも試せる） */
function fakeStorage(full = false): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k: string) => m.get(k) ?? null,
    key: (i: number) => [...m.keys()][i] ?? null,
    removeItem: (k: string) => void m.delete(k),
    setItem: (k: string, v: string) => {
      if (full) throw new Error('QuotaExceededError');
      m.set(k, v);
    },
  };
}

const A = { lon: 136.9, lat: 35.18, label: '名古屋城' };
const B = { lon: 136.908, lat: 35.128, label: '熱田神宮' };
const C = { lon: 136.805, lat: 34.858, label: '中部国際空港' };

test('場所: 同じ場所（30 m 以内・同じ名前）は 1 つにして先頭へ、消すこともできる', () => {
  let list = addPlace([], A);
  list = addPlace(list, B);
  list = addPlace(list, { ...A, lon: A.lon + 0.0002 }); // 約 18 m 東・同じ名前
  assert.deepEqual(list.map((d) => d.label), ['名古屋城', '熱田神宮']);
  assert.ok(samePlace(list[0], A));
  assert.ok(!samePlace(A, { ...A, label: '別の名前' }));
  assert.ok(!samePlace(A, { ...A, lon: A.lon + 0.001 }), '約 91 m 離れたら別');
  assert.deepEqual(removePlace(list, A).map((d) => d.label), ['熱田神宮']);
  // 多すぎたら古いものから消す
  let many: typeof list = [];
  for (let i = 0; i < MAX_PLACES + 5; i++) many = addPlace(many, { lon: 137 + i * 0.01, lat: 35, label: `場所${i}` });
  assert.equal(many.length, MAX_PLACES);
  assert.equal(many[0].label, `場所${MAX_PLACES + 4}`);
});

test('ルート: 既定の名前・同じ名前は上書き・経由地の並べ替え', () => {
  assert.equal(routeName([A, B], C), '名古屋城・熱田神宮 経由 中部国際空港');
  assert.equal(routeName([], C), '中部国際空港');
  let list = addRoute([], { name: '', vias: [A, B], dest: C, at: 1 });
  assert.equal(list[0].name, '名古屋城・熱田神宮 経由 中部国際空港', '名前が空なら既定の名前');
  list = addRoute(list, { name: '空港へ', vias: [A], dest: C, at: 2 });
  list = addRoute(list, { name: '空港へ', vias: [B], dest: C, at: 3 });
  assert.deepEqual(list.map((r) => [r.name, r.vias.map((v) => v.label).join()]), [['空港へ', '熱田神宮'], ['名古屋城・熱田神宮 経由 中部国際空港', '名古屋城,熱田神宮']]);
  assert.deepEqual(removeRoute(list, '空港へ').length, 1);
  assert.deepEqual(moveVia([A, B, C], 1, -1).map((d) => d.label), ['熱田神宮', '名古屋城', '中部国際空港']);
  assert.deepEqual(moveVia([A, B], 0, -1).map((d) => d.label), ['名古屋城', '熱田神宮'], '先頭より前へは動かない');
});

test('書き込みと読み込み: 壊れた中身は捨て、容量切れは false', () => {
  const s = fakeStorage();
  assert.equal(store(PLACES_KEY, [A, { lon: 'x', lat: 1, label: '壊れた' }], s), true);
  assert.deepEqual(loadPlaces(s), [A], '形の合わないものは読まない');
  s.setItem(ROUTES_KEY, '{壊れたJSON');
  assert.deepEqual(loadRoutes(s), []);
  assert.equal(store(ROUTES_KEY, addRoute([], { name: 'r', vias: [A], dest: C, at: 5 }), s), true);
  assert.equal(loadRoutes(s)[0].vias[0].label, '名古屋城');
  assert.equal(store(PLACES_KEY, [A], fakeStorage(true)), false);
});

test('保存した場所の並びを入れ替え、保存して読み直しても同じ順', () => {
  const s = fakeStorage();
  const A = { lon: 136.8996, lat: 35.1848, label: '名古屋城' };
  const B = { lon: 136.9087, lat: 35.1281, label: '熱田神宮' };
  const C = { lon: 136.8053, lat: 34.8584, label: '中部国際空港' };
  const moved = moveVia([A, B, C], 2, -1);
  assert.deepEqual(moved.map((d) => d.label), ['名古屋城', '中部国際空港', '熱田神宮']);
  assert.ok(store(PLACES_KEY, moved, s));
  assert.deepEqual(loadPlaces(s).map((d) => d.label), ['名古屋城', '中部国際空港', '熱田神宮']);
  assert.deepEqual(moveVia(moved, 2, 1).map((d) => d.label), ['名古屋城', '中部国際空港', '熱田神宮'], '最後より後ろへは動かない');
});
