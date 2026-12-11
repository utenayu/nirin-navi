// 端末の方位（src/app/compass.ts）の試験。
// 実行方法: cd web && npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { angleDiff, headingOf } from '../src/app/compass.ts';

test('iPhone の方位（webkitCompassHeading）に画面の向きの角度を足す', () => {
  assert.equal(headingOf({ webkitCompassHeading: 30, alpha: 10 }, 0), 30);
  assert.equal(headingOf({ webkitCompassHeading: 300, alpha: null }, 90), 30);
  assert.equal(headingOf({ webkitCompassHeading: 10, alpha: null }, -90), 280);
});

test('Android は絶対の向きの alpha（反時計回り）から 360 - alpha', () => {
  assert.equal(headingOf({ alpha: 90, absolute: true }, 0), 270);
  assert.equal(headingOf({ alpha: 0, absolute: true }, 0), 0);
});

test('方位が読めないときは null（絶対でない alpha・負の webkitCompassHeading）', () => {
  assert.equal(headingOf({ alpha: 90, absolute: false }, 0), null);
  assert.equal(headingOf({ webkitCompassHeading: -1, alpha: null }, 0), null);
  assert.equal(headingOf({ alpha: null }, 0), null);
});

test('2 つの方位の差は 0〜180', () => {
  assert.equal(angleDiff(350, 10), 20);
  assert.equal(angleDiff(10, 190), 180);
  assert.equal(angleDiff(90, 90), 0);
});
