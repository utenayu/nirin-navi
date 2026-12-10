# -*- coding: utf-8 -*-
"""名前（施設・駅・地名など）の索引を OSM から作る。

出力（out_dir/names.json）:
  {"version", "kinds": [種類の名前...], "items": [[名前, 種類の番号, 経度e5, 緯度e5, 読み], ...]}
  読み（name:ja-Hira / name:ja_kana をひらがなにしたもの）が無いときは空文字。座標は 1e-5 度の整数。
  way の代表点は点の平均（建物・敷地の真ん中あたり）。区域の relation（multipolygon）は外側の輪の点の平均（熱田神宮など）。
範囲: --bbox の四角に代表点が入るもの。

実行: .venv/bin/python pipeline/build_names.py 入力.osm.pbf 出力フォルダ --bbox 西,南,東,北
"""
import argparse
import json
import os
import sys
import tempfile
import time

import osmium

# 種類（画面の小さな印と、同じ名前が並んだときの順に使う）。上ほど優先。
KINDS = ['駅', '地名', '役所', '病院', '学校', '観光', '公園', '店', '飲食', '給油', '駐車場', '施設']
STATION = {'station', 'halt'}
PLACE = {'city', 'town', 'village', 'suburb', 'quarter', 'neighbourhood', 'hamlet', 'island', 'locality'}
FOOD = {'restaurant', 'cafe', 'fast_food', 'bar', 'pub', 'food_court', 'ice_cream'}


def kind_of(t):
    """種類の番号。索引に入れないものは None。"""
    # 駅は鉄道だけ（バスターミナルは「施設」。画面で駅名に「駅」を付けるため）
    bus = t.get('amenity') == 'bus_station' or t.get('bus') == 'yes' or t.get('highway') == 'bus_stop'
    if not bus and (t.get('railway') in STATION or t.get('public_transport') == 'station'):
        return 0
    if t.get('place') in PLACE:
        return 1
    a = t.get('amenity')
    if a in ('townhall', 'police', 'fire_station', 'post_office', 'courthouse', 'library', 'community_centre'):
        return 2
    if a in ('hospital', 'clinic') or t.get('healthcare') in ('hospital', 'clinic'):
        return 3
    if a in ('school', 'university', 'college', 'kindergarten'):
        return 4
    if t.get('tourism') in ('attraction', 'museum', 'viewpoint', 'zoo', 'aquarium', 'theme_park', 'hotel', 'camp_site') \
            or t.get('historic') or a == 'place_of_worship' or t.get('natural') == 'peak':
        return 5
    if t.get('leisure') in ('park', 'stadium', 'sports_centre', 'golf_course', 'garden'):
        return 6
    if t.get('shop'):
        return 7
    if a in FOOD:
        return 8
    if a == 'fuel':
        return 9
    if a in ('parking', 'motorcycle_parking'):
        return 10
    if a or t.get('office') or t.get('tourism') or t.get('leisure') or t.get('aeroway') in ('aerodrome', 'terminal') \
            or t.get('public_transport') == 'station':
        return 11
    return None


def kata_to_hira(s):
    return ''.join(chr(ord(c) - 0x60) if 'ァ' <= c <= 'ヶ' else c for c in s)


def reading(t):
    r = t.get('name:ja-Hira') or t.get('name:ja_kana') or t.get('name:ja-Hrkt') or ''
    return kata_to_hira(r)


def collect(pbf, bbox, tmp):
    w, s, e, n = bbox
    items = {}
    fp = (osmium.FileProcessor(pbf)
          .with_locations('sparse_file_array,%s' % os.path.join(tmp, 'nodes.idx'))
          .with_areas(osmium.filter.KeyFilter('name'))
          .with_filter(osmium.filter.KeyFilter('name')))
    for o in fp:
        if o.is_relation():
            continue
        if o.is_area() and o.from_way():   # 閉じた way は way として読む（2 重にしない）
            continue
        t = o.tags
        k = kind_of(t)
        if k is None:
            continue
        name = t.get('name:ja') or t.get('name')
        if o.is_node():
            if not o.location.valid():
                continue
            x, y = o.location.lon, o.location.lat
        elif o.is_area():
            xs = ys = 0.0
            m = 0
            for ring in o.outer_rings():
                for nd in ring:
                    if nd.location.valid():
                        xs += nd.location.lon
                        ys += nd.location.lat
                        m += 1
            if not m:
                continue
            x, y = xs / m, ys / m
        else:
            xs = ys = 0.0
            m = 0
            for nd in o.nodes:
                if nd.location.valid():
                    xs += nd.location.lon
                    ys += nd.location.lat
                    m += 1
            if not m:
                continue
            x, y = xs / m, ys / m
        if not (w <= x <= e and s <= y <= n):
            continue
        lon, lat = int(round(x * 1e5)), int(round(y * 1e5))
        # 同じ名前・同じ種類で 100 m 以内のもの（駅の点と駅舎の way など）は 1 つにする
        key = (name, k, lon // 100, lat // 100)
        if key not in items:
            items[key] = [name, k, lon, lat, reading(t)]
    return sorted(items.values(), key=lambda v: (v[1], v[0]))


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('pbf')
    ap.add_argument('out_dir')
    ap.add_argument('--bbox', required=True)
    a = ap.parse_args(argv)
    bbox = [float(v) for v in a.bbox.split(',')]
    t0 = time.time()
    with tempfile.TemporaryDirectory() as tmp:
        items = collect(a.pbf, bbox, tmp)
    os.makedirs(a.out_dir, exist_ok=True)
    p = os.path.join(a.out_dir, 'names.json')
    with open(p, 'w', encoding='utf-8') as f:
        f.write(json.dumps({'version': os.path.basename(a.pbf), 'kinds': KINDS, 'items': items},
                           ensure_ascii=False, separators=(',', ':')))
    counts = [0] * len(KINDS)
    for it in items:
        counts[it[1]] += 1
    print(f'名前 {len(items)} 件（' + '・'.join(f'{k} {c}' for k, c in zip(KINDS, counts)) + '）'
          f'・読みあり {sum(1 for it in items if it[4])}・{os.path.getsize(p) / 1e6:.2f} MB・{time.time() - t0:.0f} 秒', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
