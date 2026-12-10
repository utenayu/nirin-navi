// QR でアプリを教える（src/app/qr.ts）の試験。描いた path を画素に戻し、読み取りの部品（jsqr）で元の URL が読めるかを見る。
// 実行方法: cd web && npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import jsQR from 'jsqr';

import { qrShape } from '../src/app/qr.ts';

/** path（M x y h w v1 h-w z の並び）を黒い升の画像（1 升 4 画素）にする */
function render(size: number, d: string, px = 4): { data: Uint8ClampedArray; w: number } {
  const w = size * px;
  const data = new Uint8ClampedArray(w * w * 4).fill(255);
  const re = /M(\d+) (\d+)h(\d+)v1h-?\d+z/g;
  let m: RegExpExecArray | null;
  let rects = 0;
  while ((m = re.exec(d))) {
    rects++;
    const [x, y, len] = [Number(m[1]), Number(m[2]), Number(m[3])];
    for (let yy = y * px; yy < (y + 1) * px; yy++) {
      for (let xx = x * px; xx < (x + len) * px; xx++) {
        const i = (yy * w + xx) * 4;
        data[i] = data[i + 1] = data[i + 2] = 0;
      }
    }
  }
  assert.ok(rects > 0, '黒い升がある');
  assert.equal(d.replace(re, ''), '', 'path は升の長方形だけ');
  return { data, w };
}

test('QR: アプリの URL が読み取れる（余白 4 升）', () => {
  for (const url of ['https://nirin-navi.instant-talk.workers.dev/', 'http://127.0.0.1:5173/']) {
    const qr = qrShape(url);
    const { data, w } = render(qr.size, qr.d);
    const got = jsQR(data, w, w);
    assert.ok(got, `${url} が読めない`);
    assert.equal(got.data, url);
    // 余白（まわり 4 升）に黒い升が無い
    assert.ok(!/M[0-3] |M\d+ [0-3]h/.test(qr.d), '余白に升がある');
  }
});
