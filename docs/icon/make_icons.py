# -*- coding: utf-8 -*-
"""Go2 のアイコン（docs/icon/Go2_元画像.jpg、1024 画素・灰色の背景に青い角丸）から、配る大きさの PNG を作る。

- 角丸の外（灰色の背景と影）は、青のグラデーションを当てはめた色で埋めて正方形にする
  （iPhone・Android は自分で角を丸めるので、画像には角丸も背景も入れない）
- maskable（Android の丸・しずく形などに切り抜かれる用）は、絵を 75% に縮めて真ん中に置き、まわりを同じグラデーションで広げる
  （切り抜いても欠けない範囲は中心から半径 40%。元の絵は中心から辺の 50% まで届くため）

実行: /usr/bin/python3 docs/icon/make_icons.py（Pillow と numpy が要る。リポジトリの最上位で）
出力: web/public/icons/icon-180.png・icon-192.png・icon-512.png・maskable-512.png
"""
import os

import numpy as np
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'Go2_元画像.jpg')
OUT = os.path.join(HERE, '..', '..', 'web', 'public', 'icons')
X0, X1 = 243, 781          # 青い角丸の範囲（元画像で測った。両端を含む 243〜780）
RADIUS = 115               # 角の丸みの半径（元画像で測った）
INSET = 6                  # 角丸の縁のぼけ（灰色が混じる）を避けて内側だけ使う


def fit_gradient(sq):
    """青の部分（白い絵と縁を除く）に、色 = a + b·x + c·y を当てはめる。"""
    h, w, _ = sq.shape
    r, g, b = sq[..., 0], sq[..., 1], sq[..., 2]
    use = (b > 200) & (r < 60)
    m = np.zeros((h, w), bool)
    m[40:h - 40, 40:w - 40] = True
    ys, xs = np.nonzero(use & m)
    A = np.stack([np.ones_like(xs), xs, ys], 1).astype(float)
    coef = [np.linalg.lstsq(A, sq[ys, xs, ch].astype(float), rcond=None)[0] for ch in range(3)]
    return coef


def gradient(coef, xs, ys):
    return np.stack([np.clip(c[0] + c[1] * xs + c[2] * ys, 0, 255) for c in coef], -1)


def main():
    im = np.asarray(Image.open(SRC).convert('RGB')).astype(float)
    sq = im[X0:X1, X0:X1]
    n = sq.shape[0]
    coef = fit_gradient(sq)
    yy, xx = np.mgrid[0:n, 0:n].astype(float)
    bg = gradient(coef, xx, yy)
    # 内側の角丸だけ元の絵を使う（外は当てはめた色）
    mask = Image.new('L', (n, n), 0)
    ImageDraw.Draw(mask).rounded_rectangle([INSET, INSET, n - 1 - INSET, n - 1 - INSET], RADIUS - INSET, fill=255)
    a = np.asarray(mask).astype(float)[..., None] / 255.0
    full = Image.fromarray((sq * a + bg * (1 - a)).round().astype(np.uint8))
    os.makedirs(OUT, exist_ok=True)
    for size in (180, 192, 512):
        full.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, 'icon-%d.png' % size), optimize=True)
    # maskable: 512 の中に 75% で置き、まわりは同じ当てはめで広げる
    size, k = 512, 0.75
    inner = int(round(size * k))
    scale = n / inner                                  # maskable の 1 画素が元の何画素か
    off = (size - inner) / 2
    yy, xx = np.mgrid[0:size, 0:size].astype(float)
    canvas = Image.fromarray(gradient(coef, (xx - off) * scale, (yy - off) * scale).round().astype(np.uint8))
    canvas.paste(full.resize((inner, inner), Image.LANCZOS), (int(off), int(off)))
    canvas.save(os.path.join(OUT, 'maskable-512.png'), optimize=True)
    print('当てはめた色（左上・右上・左下・右下）:',
          [gradient(coef, np.array(x), np.array(y)).round().astype(int).tolist() for x, y in ((0, 0), (n, 0), (0, n), (n, n))])


if __name__ == '__main__':
    main()
