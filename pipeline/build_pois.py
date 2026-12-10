# -*- coding: utf-8 -*-
"""コンビニとガソリンスタンドの一覧を OSM から作る（地図に目立つ印で出す）。

出力（out_dir/pois.json）:
  {"version", "kinds": ["コンビニ", "ガソリン"], "items": [[種類の番号, 経度e5, 緯度e5, 表示名], ...]}
  表示名は brand:ja → brand → name:ja → name の順で最初にあるもの（無ければ空文字）。座標は 1e-5 度の整数。
  名前が無い店も入れる（名前の索引 names.json と違い、地図の印のため）。
  "cameras": [[経度e5, 緯度e5], ...] は速度取締機（highway=speed_camera の点。2026-12-11 に足した。items と別の
  項目にしたのは、知らない種類の番号を古い版のアプリがコンビニの印で描かないため）。
  way・区域は点の平均を代表点にする。同じ種類で 40 m 以内に重なったもの（店の点と建物の way など）は 1 つにする
  （表示名のある方を残す）。
範囲: --bbox の四角に代表点が入るもの。

実行: .venv/bin/python pipeline/build_pois.py 入力.osm.pbf 出力フォルダ --bbox 西,南,東,北
"""
import argparse
import json
import math
import os
import sys
import tempfile
import time

import osmium

KINDS = ['コンビニ', 'ガソリン']
MERGE_M = 40


def kind_of(t):
    """種類の番号。入れないものは None。"""
    if t.get('shop') == 'convenience':
        return 0
    if t.get('amenity') == 'fuel':
        return 1
    return None


def label_of(t):
    return t.get('brand:ja') or t.get('brand') or t.get('name:ja') or t.get('name') or ''


def center(o):
    """代表点（経度, 緯度）。取れなければ None。"""
    if o.is_node():
        return (o.location.lon, o.location.lat) if o.location.valid() else None
    pts = []
    if o.is_area():
        for ring in o.outer_rings():
            pts.extend(nd.location for nd in ring if nd.location.valid())
    else:
        pts.extend(nd.location for nd in o.nodes if nd.location.valid())
    if not pts:
        return None
    return (sum(p.lon for p in pts) / len(pts), sum(p.lat for p in pts) / len(pts))


def is_camera(o):
    return o.is_node() and o.tags.get('highway') == 'speed_camera'


def dedupe(raw):
    """同じ種類で MERGE_M 以内のものを 1 つにする。raw: [(種類, 経度, 緯度, 表示名)]。表示名のある方を先に残す。"""
    raw = sorted(raw, key=lambda r: (r[0], r[3] == ''))
    grid = {}
    out = []
    cell = MERGE_M / 111195.0
    for k, x, y, name in raw:
        cx, cy = int(x / cell), int(y / cell)
        cos = math.cos(math.radians(y))
        hit = False
        for gx in (cx - 1, cx, cx + 1):
            for gy in (cy - 1, cy, cy + 1):
                for (k2, x2, y2) in grid.get((gx, gy), ()):
                    if k2 == k and math.hypot((x - x2) * cos, y - y2) * 111195.0 <= MERGE_M:
                        hit = True
        if hit:
            continue
        grid.setdefault((cx, cy), []).append((k, x, y))
        out.append([k, int(round(x * 1e5)), int(round(y * 1e5)), name])
    out.sort(key=lambda v: (v[0], v[1], v[2]))
    return out


def collect(pbf, bbox, tmp):
    w, s, e, n = bbox
    raw = []
    cams = set()
    keys = osmium.filter.KeyFilter('shop', 'amenity')
    fp = (osmium.FileProcessor(pbf)
          .with_locations('sparse_file_array,%s' % os.path.join(tmp, 'nodes.idx'))
          .with_areas(keys)
          .with_filter(osmium.filter.KeyFilter('shop', 'amenity', 'highway')))
    for o in fp:
        if o.is_relation():
            continue
        if is_camera(o):
            if o.location.valid() and w <= o.location.lon <= e and s <= o.location.lat <= n:
                cams.add((int(round(o.location.lon * 1e5)), int(round(o.location.lat * 1e5))))
            continue
        if 'shop' not in o.tags and 'amenity' not in o.tags:   # 道（highway）の線は読み飛ばす
            continue
        if o.is_area() and o.from_way():   # 閉じた way は way として読む（2 重にしない）
            continue
        k = kind_of(o.tags)
        if k is None:
            continue
        c = center(o)
        if c is None or not (w <= c[0] <= e and s <= c[1] <= n):
            continue
        raw.append((k, c[0], c[1], label_of(o.tags)))
    return dedupe(raw), sorted([list(c) for c in cams])


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('pbf')
    ap.add_argument('out_dir')
    ap.add_argument('--bbox', required=True)
    a = ap.parse_args(argv)
    bbox = [float(v) for v in a.bbox.split(',')]
    t0 = time.time()
    with tempfile.TemporaryDirectory() as tmp:
        items, cameras = collect(a.pbf, bbox, tmp)
    os.makedirs(a.out_dir, exist_ok=True)
    p = os.path.join(a.out_dir, 'pois.json')
    with open(p, 'w', encoding='utf-8') as f:
        f.write(json.dumps({'version': os.path.basename(a.pbf), 'kinds': KINDS, 'items': items, 'cameras': cameras},
                           ensure_ascii=False, separators=(',', ':')))
    counts = [sum(1 for it in items if it[0] == k) for k in range(len(KINDS))]
    print('印 %d 件（%s）・速度取締機 %d・名前あり %d・%.2f MB・%.0f 秒' % (
        len(items), '・'.join('%s %d' % kc for kc in zip(KINDS, counts)), len(cameras),
        sum(1 for it in items if it[3]), os.path.getsize(p) / 1e6, time.time() - t0), flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
