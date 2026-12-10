# -*- coding: utf-8 -*-
"""愛知県警察の速度取締指針（重点路線）と可搬式オービスの実施予定を、走行中に知らせる「対象エリア」にする。

入力:
  pipeline/police/速度取締指針_*.csv  警察署・重点路線・地域・規制速度・重点取締時間帯（PDF から作った表。2026-12-11）
  pipeline/police/可搬式_*.csv        実施予定日・場所（市区町村）・路線（PDF から作った表。毎月）
  OSM（道の名前・番号と、市区町村の境界）・住所の索引（towns.json。町字の代表点）
出力 out_dir/police.json:
  {"version", "source": [出典],
   "areas": [{"name": "名古屋市千種区", "rings": [[経度e5, 緯度e5, ...], ...]}],   市区町村の境界（OSM、間引き）
   "items": [{"t": "指針" | "可搬", "st": 警察署, "route": 路線, "where": 地域, "kmh": 規制速度, "time": [[開始hhmm, 終了hhmm], ...] | null,
              "school": 登下校時間帯か, "date": "YYYY-MM-DD"（可搬だけ）,
              "lines": [[経度e5, 緯度e5, ...], ...]（路線の道。あればこの線から 25 m 以内が対象）,
              "areas": [areas の番号]（線が無いときの対象＝市区町村の中）,
              "zone": [経度e5, 緯度e5, 半径m] | null（線も市区町村も無いときの対象＝町の範囲の目安の円）}]}
対象エリアの決め方:
  - 地域が町名（例: 東山元町地内）: 住所の索引で町字を引き（丁目・字を含めて）、その代表点の広がりを円にする。
    同じ町名が複数の市にあれば、その警察署の他の行・警察署の市に近い方。路線の道のうち円の中の部分を線にする。
  - 地域が市区町村（例: 豊明市内・管内全域・学区・交番管内）: その警察署の市区町村の境界の中の路線の道。路線名が
    無い（市道・学区など）ときは境界そのもの。
  - 高速道路（高速道路交通警察隊）: 愛知の範囲の路線の道全部。
  - 可搬式: 実施予定日に、その市区町村の中（路線があればその道）。
実行: .venv/bin/python pipeline/build_police.py 入力.osm.pbf towns.json 出力フォルダ --bbox 西,南,東,北
"""
import argparse
import csv
import glob
import json
import math
import os
import re
import sys
import tempfile
import time

import osmium

HERE = os.path.dirname(os.path.abspath(__file__))
POLICE_DIR = os.path.join(HERE, 'police')
SOURCE = [
    '愛知県警察「速度取締指針」（各警察署・高速道路交通警察隊、令和8年）を加工して作成',
    '愛知県警察「可搬式オービス実施予定」を加工して作成',
    '記載の場所・時間帯以外でも取締りは行われます',
]

# 警察署の市区町村（行が町名だけのとき・管内全域のときに使う）。警察署の名前の市を置いた。
# 管轄の全部ではない（例: 豊田警察署はみよし市も受け持つかは未確認なので入れていない）。
STATION_CITY = {
    '千種': ['名古屋市千種区'], '東': ['名古屋市東区'], '北': ['名古屋市北区'], '西': ['名古屋市西区'],
    '中村': ['名古屋市中村区'], '中': ['名古屋市中区'], '昭和': ['名古屋市昭和区'], '瑞穂': ['名古屋市瑞穂区'],
    '熱田': ['名古屋市熱田区'], '中川': ['名古屋市中川区'], '南': ['名古屋市南区'], '港': ['名古屋市港区'],
    '守山': ['名古屋市守山区'], '緑': ['名古屋市緑区'], '名東': ['名古屋市名東区'], '天白': ['名古屋市天白区'],
    '西枇杷島': ['清須市', '北名古屋市'], '愛知': ['日進市', '長久手市', '豊明市', '愛知郡東郷町'],
    '瀬戸': ['瀬戸市'], '春日井': ['春日井市'], '小牧': ['小牧市'], '江南': ['江南市', '岩倉市', '丹羽郡大口町'],
    '犬山': ['犬山市'], '一宮': ['一宮市'], '稲沢': ['稲沢市'], '津島': ['津島市', 'あま市', '愛西市'],
    '蟹江': ['海部郡蟹江町', '弥富市', '海部郡飛島村'], '知多': ['知多市'], '半田': ['半田市'],
    '東海': ['東海市', '大府市'], '常滑': ['常滑市'], '刈谷': ['刈谷市'], '碧南': ['碧南市', '高浜市'],
    '安城': ['安城市', '知立市'], '西尾': ['西尾市'], '岡崎': ['岡崎市', '額田郡幸田町'], '豊田': ['豊田市'],
    '足助': ['豊田市'], '設楽': ['北設楽郡設楽町', '北設楽郡東栄町', '北設楽郡豊根村'], '新城': ['新城市'],
    '豊川': ['豊川市'], '蒲郡': ['蒲郡市'], '豊橋': ['豊橋市'], '田原': ['田原市'], '高速道路交通警察隊': [],
}

ROAD_HW = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
           'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'}
NAME_TAGS = ('name', 'name:ja', 'official_name', 'alt_name', 'old_name', 'loc_name', 'nat_name')
KAN = '〇一二三四五六七八九'
ZONE_MIN, ZONE_MAX, ZONE_PAD = 600.0, 2500.0, 400.0   # 町の範囲の円（m）
SIMPLIFY_LINE_M, SIMPLIFY_AREA_M = 4.0, 40.0


# ---- 表 ----------------------------------------------------------------------

def parse_time(s):
    """'7:00-9:00,13:00-20:00' → ([[700, 900], [1300, 2000]], False)。登下校は (None, True)。"""
    s = s.strip()
    if '登下校' in s:
        return None, True
    out = []
    for part in s.split(','):
        m = re.match(r'^\s*(\d{1,2}):(\d\d)\s*-\s*(\d{1,2}):(\d\d)\s*$', part)
        if not m:
            raise ValueError('時間帯が読めない: %r' % s)
        a, b, c, d = (int(x) for x in m.groups())
        out.append([a * 100 + b, c * 100 + d])
    return out, False


def kanji_num(n):
    n = int(n)
    if n < 10:
        return KAN[n]
    t, o = divmod(n, 10)
    return ('' if t == 1 else KAN[t]) + '十' + (KAN[o] if o else '')


def route_keys(route):
    """路線 → OSM で探す鍵の並び。('ref', '19') は国道の番号、('name', '名古屋長久手線') は名前に含む。
    市道・県道・学区など路線を特定できないものは []。"""
    r = re.sub(r'^[①-⑳Ａ-Ｚ]\s*', '', route.strip())
    r = re.sub(r'（[^）]*）|\([^)]*\)', '', r)
    keys = []
    for part in re.split(r'[・]', r):
        part = part.strip()
        m = re.match(r'^国道\s*(\d+)\s*号', part)
        if m:
            keys.append(('ref', m.group(1)))
            continue
        part = re.sub(r'^(主要地方道|一般県道|県道|名古屋市道|犬山市道|小牧市道|市道|町道)', '', part)
        if part == '名古屋高速道路':   # OSM では「名古屋高速都心環状線」「名古屋高速3号大高線」など
            part = '名古屋高速'
        if not part or re.search(r'学区|通学路|^その他|[東西南北]部', part):
            continue
        keys.append(('name', part))
    return keys


# 名古屋高速の線の呼び名 → OSM の名前（2026-12-11 に中部の OSM で数えた名前: 名古屋高速都心環状線・名古屋高速環状線・
# 名古屋高速3号大高線・名古屋高速3号線・名古屋高速3号線大高線 など）
NAGOYA_KOUSOKU = {
    '環状線': ['名古屋高速都心環状線', '名古屋高速環状線'],
    '大高線': ['名古屋高速3号'],
    '楠線': ['名古屋高速1号'],
    '東山線': ['名古屋高速2号'],
    '東海線': ['名古屋高速4号', '名古屋高速東海線'],
    '万場線': ['名古屋高速5号'],
    '清須線': ['名古屋高速6号'],
    '小牧線': ['名古屋高速11号'],
    '一宮線': ['名古屋高速16号'],
}


def nagoya_kousoku_keys(where):
    """名古屋高速の行の地域（'環状線・大高線'）→ その線だけの鍵。読めなければ名古屋高速の全部。"""
    keys = [('name', n) for p in re.split(r'[・、]', where) for n in NAGOYA_KOUSOKU.get(p.strip(), [])]
    return keys or [('name', '名古屋高速')]


def town_pieces(where):
    """地域 → 町名の並び（'白壁・出来町地内' → ['白壁', '出来町']）。市区町村の頭はそのまま残す。"""
    a = re.sub(r'(地内|周辺|ほか|等|地区|内)$', '', where.strip())
    a = re.sub(r'(地内|周辺|ほか|等)', '', a)
    a = re.sub(r'(\d+)丁目', lambda m: kanji_num(m.group(1)) + '丁目', a)
    return [re.sub(r'内$', '', p.strip()) for p in re.split(r'[、・,]|及び', a) if p.strip()]


def is_wide(where):
    return bool(re.search(r'全域|管内|学区|交番|～|IC|JCT|環状線', where))


# ---- 住所の索引 -----------------------------------------------------------------

class Towns:
    def __init__(self, path):
        with open(path, encoding='utf-8') as f:
            d = json.load(f)
        self.cities = [c[1] for c in d['cities']]
        self.city_xy = {c[1]: (c[2] / 1e5, c[3] / 1e5) for c in d['cities']}
        self.towns = [(self.cities[t[0]], t[1], t[2] / 1e5, t[3] / 1e5) for t in d['towns']]

    def split_city(self, p):
        """'江南市般若町' → ('江南市', '般若町')。名古屋市の区は '名古屋市西区' と '西区' のどちらでも。"""
        for c in sorted(self.cities, key=len, reverse=True):
            for name in (c, re.sub(r'^.+郡', '', c), c.replace('名古屋市', '')):
                if name and p.startswith(name) and (len(p) == len(name) or name.endswith(('市', '区', '町', '村'))):
                    return c, p[len(name):]
        return None, p

    def find(self, name, cities=None, loose=False):
        """町名 → 町字の候補 [(市, 町字, 経度, 緯度)]。丁目・字（空白の後）・「町」の有無まで同じ町とみる。
        「〇〇町」は後ろに字が続くもの（般若町中山）も同じ町。loose は cities の中で名前を含むもの（七宝町沖之島・大名倉）。"""
        if not name:
            return []
        base = name[:-1] if name.endswith('町') and len(name) > 2 else name
        out = []
        for c, t, x, y in self.towns:
            if cities and c not in cities:
                continue
            head = t.split(' ')[0]
            if head.startswith('大字'):
                head = head[2:]
            ok = False
            for n in (name, base, base + '町'):
                if head == n or (head.startswith(n) and re.match(r'^[一二三四五六七八九十]+丁目$', head[len(n):])):
                    ok = True
                    break
            if not ok and name.endswith('町') and len(name) >= 3 and head.startswith(name):
                ok = True
            if not ok and loose and name in head:
                ok = True
            if ok:
                out.append((c, t, x, y))
        return out


def city_of(T, text):
    """字が市区町村の名前そのものならその市区町村（「幸田地内」→ 額田郡幸田町 のように町・市・村を足しても見る）。"""
    c, rest = T.split_city(text)
    if c and not rest:
        return c
    for suf in ('町', '市', '村'):
        c, rest = T.split_city(text + suf)
        if c and not rest:
            return c
    return None


def dist_m(ax, ay, bx, by):
    k = math.cos(math.radians((ay + by) / 2))
    return math.hypot((ax - bx) * k, ay - by) * 111195.0


# ---- OSM -----------------------------------------------------------------------

def way_matches(tags, keys):
    """道の tags が鍵のどれかに当たるか（当たった鍵の番号の集合）。"""
    hit = set()
    hw = tags.get('highway')
    names = [tags.get(k) for k in NAME_TAGS if tags.get(k)]
    refs = [r.strip() for r in (tags.get('ref') or '').split(';') if r.strip()]
    for i, (kind, val) in enumerate(keys):
        if kind == 'ref':
            if hw in ('trunk', 'primary', 'secondary', 'trunk_link', 'primary_link') and val in refs:
                hit.add(i)
            elif any(n == '国道%s号' % val or n.startswith('国道%s号' % val) for n in names):
                hit.add(i)
        else:
            for n in names:
                j = n.find(val)
                if j >= 0 and not (j > 0 and n[j - 1] == '新'):   # 「東名高速道路」で「新東名高速道路」を拾わない
                    hit.add(i)
                    break
    return hit


def simplify(pts, tol_m):
    """Douglas-Peucker（pts は [(経度, 緯度)]）。"""
    if len(pts) < 3:
        return pts
    k = math.cos(math.radians(pts[0][1])) * 111195.0
    xy = [(x * k, y * 111195.0) for x, y in pts]
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = xy[a]
        bx, by = xy[b]
        L = math.hypot(bx - ax, by - ay)
        far, idx = -1.0, -1
        for i in range(a + 1, b):
            px, py = xy[i]
            # 両端が同じ点（閉じた輪）なら、その点からの距離で測る
            d = abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / L if L > 1e-6 else math.hypot(px - ax, py - ay)
            if d > far:
                far, idx = d, i
        if far > tol_m:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    return [p for p, k2 in zip(pts, keep) if k2]


def read_osm(pbf, bbox, keys, area_names, tmp):
    """路線の鍵に当たる道（鍵の番号 → 線の並び）と、名前の当たる行政界（名前 → [(輪の並び, 代表点)]）。"""
    w, s, e, n = bbox
    lines = {i: [] for i in range(len(keys))}
    areas = {}
    fp = (osmium.FileProcessor(pbf)
          .with_locations('sparse_file_array,%s' % os.path.join(tmp, 'nodes.idx'))
          .with_areas(osmium.filter.TagFilter(('boundary', 'administrative')))
          .with_filter(osmium.filter.KeyFilter('highway', 'boundary')))
    for o in fp:
        if o.is_area():
            if o.from_way():
                continue
            name = o.tags.get('name')
            if name not in area_names or o.tags.get('admin_level') not in ('7', '8'):
                continue
            rings = []
            for ring in o.outer_rings():
                pts = [(nd.lon, nd.lat) for nd in ring if nd.location.valid()]
                if len(pts) >= 4:
                    rings.append(simplify(pts, SIMPLIFY_AREA_M))
            if rings:
                allp = [p for r in rings for p in r]
                cx = sum(p[0] for p in allp) / len(allp)
                cy = sum(p[1] for p in allp) / len(allp)
                areas.setdefault(name, []).append((rings, (cx, cy)))
            continue
        if not o.is_way() or o.tags.get('highway') not in ROAD_HW:
            continue
        hit = way_matches(o.tags, keys)
        if not hit:
            continue
        pts = [(nd.lon, nd.lat) for nd in o.nodes if nd.location.valid()]
        if len(pts) < 2 or not any(w <= x <= e and s <= y <= n for x, y in pts):
            continue
        for i in hit:
            lines[i].append(pts)
    return lines, areas


def point_in_rings(x, y, rings):
    inside = False
    for r in rings:
        j = len(r) - 1
        for i in range(len(r)):
            xi, yi = r[i]
            xj, yj = r[j]
            if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
                inside = not inside
            j = i
    return inside


def densify(pts, step_m=50.0):
    """小片を step_m 以下に分ける（長い小片を丸ごと残したり捨てたりしないため）。"""
    out = [pts[0]]
    for a, b in zip(pts, pts[1:]):
        n = int(dist_m(a[0], a[1], b[0], b[1]) // step_m)
        for k in range(1, n + 1):
            t = k / (n + 1)
            out.append((a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t))
        out.append(b)
    return out


def clip(lines, keep):
    """線を、点の判定 keep(x, y) が真の続きの部分に切る（50 m ごとに分けてから、両端のどちらかが入る小片を残す）。"""
    out = []
    for pts in lines:
        pts = densify(pts)
        cur = []
        for a, b in zip(pts, pts[1:]):
            if keep(*a) or keep(*b):
                if not cur:
                    cur = [a]
                cur.append(b)
            elif cur:
                out.append(cur)
                cur = []
        if len(cur) >= 2:
            out.append(cur)
    return out


def e5(pts):
    return [v for x, y in pts for v in (int(round(x * 1e5)), int(round(y * 1e5)))]


# ---- 組み立て --------------------------------------------------------------------

def load_rows():
    shishin, kahan = [], []
    for p in sorted(glob.glob(os.path.join(POLICE_DIR, '速度取締指針_*.csv'))):
        with open(p, encoding='utf-8') as f:
            shishin += list(csv.DictReader(f))
    for p in sorted(glob.glob(os.path.join(POLICE_DIR, '可搬式_*.csv'))):
        with open(p, encoding='utf-8') as f:
            kahan += list(csv.DictReader(f))
    return shishin, kahan


def osm_area_name(city):
    """住所の索引の市区町村 → OSM の行政界の名前（'名古屋市千種区' → '千種区'、'愛知郡東郷町' → '東郷町'）。"""
    return re.sub(r'^名古屋市(.+区)$', r'\1', re.sub(r'^.+郡', '', city))


def build(pbf, towns_path, bbox, log=print):
    T = Towns(towns_path)
    shishin, kahan = load_rows()
    stats = {}

    # 行ごとの対象: 町の円・市区町村
    def resolve_city(text):
        return city_of(T, text)

    items = []
    for r in shishin:
        st = r['警察署']
        time_, school = parse_time(r['重点取締時間帯'])
        it = {'t': '指針', 'st': st, 'route': r['重点路線'], 'where': r['地域'], 'kmh': r['規制速度'],
              'time': time_, 'school': school, 'keys': route_keys(r['重点路線']), 'cities': [], 'zone': None}
        where = r['地域']
        pieces = town_pieces(where)
        cities = [resolve_city(p) for p in pieces]
        if st == '高速道路交通警察隊':
            it['kind'] = '高速'
            if r['重点路線'].strip() == '名古屋高速道路':   # 線の名前は地域の欄にある
                it['keys'] = nagoya_kousoku_keys(where)
        elif pieces and all(cities):
            it['kind'], it['cities'] = '市区町村', cities
        elif is_wide(where) or not pieces:
            it['kind'], it['cities'] = '管内', STATION_CITY[st]
        else:
            it['kind'], it['pieces'] = '町', pieces
        items.append(it)

    # 町: 候補を引き、同名が複数の市なら警察署の他の行・警察署の市に近い方
    anchors = {}
    for it in items:
        if it['kind'] != '町':
            continue
        it['cands'] = []
        for p in it['pieces']:
            c, name = T.split_city(p)
            hits = T.find(name, [c] if c else None)
            if not hits:
                hits = T.find(name, [c] if c else STATION_CITY[it['st']], loose=True)
            it['cands'].append(hits)
            cs = {h[0] for h in hits}
            if len(cs) == 1:
                anchors.setdefault(it['st'], []).append((sum(h[2] for h in hits) / len(hits), sum(h[3] for h in hits) / len(hits)))
    for it in items:
        if it['kind'] != '町':
            continue
        st_cities = STATION_CITY[it['st']]
        ref = anchors.get(it['st']) or [T.city_xy[c] for c in st_cities if c in T.city_xy]
        pts = []
        for hits in it['cands']:
            if not hits:
                continue
            by_city = {}
            for h in hits:
                by_city.setdefault(h[0], []).append(h)

            def score(c):
                hs = by_city[c]
                cx = sum(h[2] for h in hs) / len(hs)
                cy = sum(h[3] for h in hs) / len(hs)
                return (0 if c in st_cities else 1, min(dist_m(cx, cy, ax, ay) for ax, ay in ref) if ref else 0)

            best = min(by_city, key=score)
            pts += [(h[2], h[3]) for h in by_city[best]]
        if not pts:
            it['kind'], it['cities'] = '管内', STATION_CITY[it['st']]   # 町が引けない → 警察署の市区町村
            stats['町が引けず市区町村に'] = stats.get('町が引けず市区町村に', 0) + 1
            log('  町が引けない: %s署 %s / %s' % (it['st'], it['route'], it['where']))
            continue
        cx = sum(p[0] for p in pts) / len(pts)
        cy = sum(p[1] for p in pts) / len(pts)
        rad = max(dist_m(cx, cy, x, y) for x, y in pts) + ZONE_PAD
        it['zone'] = (cx, cy, min(ZONE_MAX, max(ZONE_MIN, rad)))

    for r in kahan:
        place = r['場所'].strip()
        city = resolve_city(re.sub(r'内$', '', place))
        if not city:
            raise ValueError('可搬式の場所の市区町村が読めない: %r' % place)
        route = (r.get('路線') or '').strip()
        items.append({'t': '可搬', 'st': '', 'route': route, 'where': place, 'kmh': '', 'time': None, 'school': False,
                      'date': r['実施予定日'].strip(), 'keys': route_keys(route) if route else [], 'kind': '市区町村',
                      'cities': [city], 'zone': None})

    # OSM を 1 回読む
    keys = sorted({k for it in items for k in it['keys']})
    key_ix = {k: i for i, k in enumerate(keys)}
    area_cities = sorted({c for it in items for c in it['cities']})
    names = {osm_area_name(c) for c in area_cities}
    with tempfile.TemporaryDirectory() as tmp:
        way_lines, osm_areas = read_osm(pbf, bbox, keys, names, tmp)

    # 行政界: 同じ名前が複数あれば住所の索引の市の代表点に近いもの
    areas, area_ix = [], {}
    for c in area_cities:
        cands = osm_areas.get(osm_area_name(c))
        if not cands:
            log('  行政界が無い: %s' % c)
            stats['行政界が無い'] = stats.get('行政界が無い', 0) + 1
            continue
        cx, cy = T.city_xy[c]
        rings, _ = min(cands, key=lambda a: dist_m(a[1][0], a[1][1], cx, cy))
        area_ix[c] = len(areas)
        areas.append({'name': c, 'rings': [e5(r) for r in rings], '_rings': rings})

    out_items = []
    for it in items:
        lines = [pts for k in it['keys'] for pts in way_lines[key_ix[k]]]
        if it['keys'] and not lines:
            log('  道が見つからない: %s %s / %s（鍵 %s）' % (it['t'], it['route'], it['where'], it['keys']))
            stats['道が見つからない'] = stats.get('道が見つからない', 0) + 1
        ai = [area_ix[c] for c in it['cities'] if c in area_ix]
        if it['kind'] == '町' and it['zone']:
            cx, cy, rad = it['zone']
            lines = clip(lines, lambda x, y: dist_m(x, y, cx, cy) <= rad)
        elif it['kind'] in ('市区町村', '管内') and ai:
            rings = [r for i in ai for r in areas[i]['_rings']]
            lines = clip(lines, lambda x, y: point_in_rings(x, y, rings))
        lines = [simplify(p, SIMPLIFY_LINE_M) for p in lines]
        lines = [p for p in lines if len(p) >= 2]
        o = {'t': it['t'], 'st': it['st'], 'route': it['route'], 'where': it['where'], 'kmh': it['kmh'],
             'time': it['time'], 'school': it['school']}
        if it['t'] == '可搬':
            o['date'] = it['date']
        if lines:
            o['lines'] = [e5(p) for p in lines]
        elif ai:
            o['areas'] = ai
        elif it['zone']:
            o['zone'] = [int(round(it['zone'][0] * 1e5)), int(round(it['zone'][1] * 1e5)), int(round(it['zone'][2]))]
        else:
            log('  対象エリアが作れない: %s %s / %s' % (it['t'], it['route'], it['where']))
            stats['対象エリアが作れない'] = stats.get('対象エリアが作れない', 0) + 1
            continue
        k = '線' if lines else ('市区町村' if ai else '町の円')
        stats['%s:%s' % (it['t'], k)] = stats.get('%s:%s' % (it['t'], k), 0) + 1
        out_items.append(o)
    for a in areas:
        del a['_rings']
    return {'source': SOURCE, 'areas': areas, 'items': out_items}, stats


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('pbf')
    ap.add_argument('towns')
    ap.add_argument('out_dir')
    ap.add_argument('--bbox', required=True)
    a = ap.parse_args(argv)
    bbox = [float(v) for v in a.bbox.split(',')]
    t0 = time.time()
    data, stats = build(a.pbf, a.towns, bbox)
    data = {'version': os.path.basename(a.pbf), **data}
    os.makedirs(a.out_dir, exist_ok=True)
    p = os.path.join(a.out_dir, 'police.json')
    with open(p, 'w', encoding='utf-8') as f:
        f.write(json.dumps(data, ensure_ascii=False, separators=(',', ':')))
    print('取締りの対象 %d 件（%s）・市区町村 %d・%.2f MB・%.0f 秒' % (
        len(data['items']), '・'.join('%s %d' % kv for kv in sorted(stats.items())), len(data['areas']),
        os.path.getsize(p) / 1e6, time.time() - t0), flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
