// 話す言葉の決め方（src/alerts/announcer.ts）の試験。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Announcer, PHRASE } from '../src/alerts/announcer.ts';
import type { Evaluation } from '../src/alerts/engine.ts';

const ev = (limit: number | null, ...alerts: [string, Evaluation['alerts'][number]['kind']][]): Evaluation => ({
  limitKmh: limit,
  signKmh: limit,
  alerts: alerts.map(([id, kind]) => ({ id, kind, dist: 30 })),
});
const texts = (s: { text: string }[]) => s.map((x) => x.text);

test('同じ一時停止は 1 回だけ。1 分見えなければまた話す', () => {
  const a = new Announcer();
  assert.deepEqual(texts(a.update(ev(null, ['s1', 'stop']), 20, 0)), [PHRASE.stop]);
  assert.deepEqual(texts(a.update(ev(null, ['s1', 'stop']), 20, 1000)), []);
  assert.deepEqual(texts(a.update(ev(null, ['s2', 'stop']), 20, 2000)), [PHRASE.stop], '別の一時停止');
  a.update(ev(null), 20, 30000);
  assert.deepEqual(texts(a.update(ev(null, ['s1', 'stop']), 20, 31000)), [], '30 秒では忘れない');
  a.update(ev(null), 20, 100000);
  assert.deepEqual(texts(a.update(ev(null, ['s1', 'stop']), 20, 101000)), [PHRASE.stop], '1 分たてば忘れる');
});

test('逆走は 8 秒おきにくり返し、急ぎで話す', () => {
  const a = new Announcer();
  const first = a.update(ev(null, ['w', 'wrongway']), 20, 0);
  assert.deepEqual(first, [{ text: PHRASE.wrongway, urgent: true }]);
  assert.deepEqual(texts(a.update(ev(null, ['w', 'wrongway']), 20, 5000)), []);
  assert.deepEqual(texts(a.update(ev(null, ['w', 'wrongway']), 20, 8000)), [PHRASE.wrongway]);
});

test('逆走は名前が変わっても続いている間は 8 秒おき（線→区間の切り替わり・区間ごとの名前）', () => {
  const a = new Announcer();
  assert.deepEqual(texts(a.update(ev(null, ['ow:1,2', 'wrongway']), 20, 0)), [PHRASE.wrongway]);
  assert.deepEqual(texts(a.update(ev(null, ['seg:35776', 'wrongway']), 20, 1000)), [], '道路網が用意できて区間の判定に移った');
  assert.deepEqual(texts(a.update(ev(null, ['seg:35777', 'wrongway']), 20, 2000)), [], '次の区間');
  assert.deepEqual(texts(a.update(ev(null, ['seg:35776', 'wrongway'], ['ow:1,2', 'wrongway']), 20, 3000)), [], '同じ回に 2 つ');
  a.update(ev(null), 20, 4000); // 1 回だけ途切れても続きとみなす
  assert.deepEqual(texts(a.update(ev(null, ['seg:35778', 'wrongway']), 20, 5000)), []);
  assert.deepEqual(texts(a.update(ev(null, ['seg:35779', 'wrongway']), 20, 8000)), [PHRASE.wrongway], '8 秒たてば言い直す');
  a.update(ev(null), 20, 9000);
  assert.deepEqual(texts(a.update(ev(null, ['seg:9', 'wrongway']), 20, 12500)), [PHRASE.wrongway], '3 秒以上途切れたら新しい逆走');
  assert.deepEqual(
    a.update(ev(null, ['seg:9', 'wrongway'], ['cl:1,2', 'closed']), 20, 13000),
    [{ text: PHRASE.closed, urgent: true }],
    '通行止めは逆走と別に数える',
  );
});

test('制限速度は 3 秒そのままなら知らせ、同じ値はくり返さない', () => {
  const a = new Announcer();
  assert.deepEqual(texts(a.update(ev(40), 30, 0)), []);
  assert.deepEqual(texts(a.update(ev(40), 30, 2000)), []);
  assert.deepEqual(texts(a.update(ev(40), 30, 3000)), ['制限速度は、40キロです']);
  assert.deepEqual(texts(a.update(ev(40), 30, 9000)), []);
  // 一瞬だけ別の値になっても知らせない
  a.update(ev(60), 30, 10000);
  assert.deepEqual(texts(a.update(ev(40), 30, 11000)), []);
  assert.deepEqual(texts(a.update(ev(40), 30, 15000)), []);
});

test('速度超過は 3 秒続いたら、20 秒おき', () => {
  const a = new Announcer();
  a.update(ev(30), 20, 0);
  a.update(ev(30), 20, 3000); // 制限速度の案内
  assert.deepEqual(texts(a.update(ev(30), 40, 4000)), []);
  assert.deepEqual(texts(a.update(ev(30), 40, 7000)), ['速度に注意してください']);
  assert.deepEqual(texts(a.update(ev(30), 40, 10000)), []);
  assert.deepEqual(texts(a.update(ev(30), 40, 27000)), ['速度に注意してください']);
  assert.deepEqual(texts(a.update(ev(30), 34, 28000)), [], '制限 + 5 以内は言わない');
  assert.equal(a.isOver(ev(30), 36), true);
  assert.equal(a.isOver(ev(30), 35), false);
});
