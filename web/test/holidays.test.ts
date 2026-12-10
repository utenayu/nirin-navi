// 祝日の計算（src/alerts/holidays.ts）を内閣府の公表データ（2022〜2027 年）と照合する。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { holidaysOf } from '../src/alerts/holidays.ts';

const rows = readFileSync(new URL('./fixtures/syukujitsu_2022_2027.csv', import.meta.url), 'utf8')
  .split('\n')
  .filter((l) => /^\d{4}\//.test(l));

test('2022〜2027 年の祝日が内閣府の一覧と一致する', () => {
  const official = new Map<number, Set<number>>();
  for (const l of rows) {
    const [y, m, d] = l.split(',')[0].split('/').map(Number);
    if (!official.has(y)) official.set(y, new Set());
    official.get(y)!.add(m * 100 + d);
  }
  assert.equal(official.size, 6);
  let n = 0;
  for (const [y, want] of official) {
    const got = holidaysOf(y);
    assert.deepEqual([...got].sort((a, b) => a - b), [...want].sort((a, b) => a - b), `${y} 年`);
    n += want.size;
  }
  console.log(`祝日 ${n} 日を照合`);
});
