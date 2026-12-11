# -*- coding: utf-8 -*-
"""OSM の .osm.pbf から、端末の中で経路探索する道路網を作る。段階 0 の版（v0）。

曲がる向きの規制は OSM の turn restriction（右左折禁止・指定方向のみ）を turns.json に書く（2026-12-10）。
入れていないもの: JARTIC の指定方向外、JARTIC の規制（時間帯の通行止め・最高速度は segments.json 側）、
一方通行の除外（oneway:moped など）。
通れる区分の決め方（access_bits）は仮。日本の OSM での motorcycle / moped の使い分けは段階 3 で確かめる。

使い方: python pipeline/build_graph.py 入力.osm.pbf 出力フォルダ --bbox 西,南,東,北 [--tmp 作業用フォルダ]
出力: graph.bin.gz.000…（経路探索の核）、shape.bin.gz.000…（線の形）、graph.json（件数・大きさ・分けたファイル名）、
      turns.json（曲がる向きの規制。{"source": {"graph_core_sha256"}, "turns": [[経由の節点, 入る区間, 出る区間, only], …]}）
      motorway.json（高速・有料道路の案内。2026-12-11）: {"source": {"graph_core_sha256"}, "names": [字…],
        "segs": [[区間, 道の名前の番号, 方面の番号, 路線番号の番号, 車線数, turn:lanes の番号, destination:ref の番号,
                  destination:lanes の番号], …]（高速・自動車専用道路・有料道路の区間。番号が無ければ -1、車線数が無ければ 0。
                  4 つ目からは 2026-12-11 に案内板のために足した）,
        "junctions": [[節点, 名前の番号, 番号の字], …]（OSM の highway=motorway_junction。○○IC・○○JCT）,
        "tolls": [[経度e5, 緯度e5, 名前の番号], …]（barrier=toll_booth。料金所）}
      gzip -9 したものを --part-mib（既定 20）ごとに切る。Cloudflare Pages の 1 ファイル 25 MiB の上限のため
"""
import argparse
import gzip
import hashlib
import json
import os
import shutil
import sys
import tempfile
import time
from array import array

import numpy as np
import osmium

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from graph_format import (CLASS_SHIFT, F_MOPED, F_MOTO, F_MOTORWAY, F_REVERSED, F_ROUNDABOUT,  # noqa: E402
                          F_SMALL, F_TOLL, HIGHWAY_CLASS, write_graph)

# 道路の種類ごとの既定の速さ（km/h、標識の無い所の目安）
DEFAULT_SPEED = {
    'motorway': 80, 'motorway_link': 40, 'trunk': 50, 'trunk_link': 40, 'primary': 50, 'primary_link': 40,
    'secondary': 40, 'secondary_link': 30, 'tertiary': 40, 'tertiary_link': 30, 'unclassified': 30,
    'residential': 30, 'living_street': 15, 'road': 30, 'service': 15,
}
SKIP_SERVICE = {'parking_aisle', 'driveway', 'drive-through', 'emergency_access'}
YES = {'yes', 'designated', 'permissive', 'destination'}
NO = {'no', 'private', 'agricultural', 'forestry', 'delivery'}
R_EARTH = 6371008.8


def access_bits(tags, hw):
    """区分ごとに通れるか（F_MOPED / F_SMALL / F_MOTO の組み合わせ）。仮の規則。"""
    if hw == 'service' and tags.get('service') in SKIP_SERVICE:
        return 0
    # 高速道路・自動車専用道路は 125cc 以下が通れない（道路交通法）
    restricted = hw in ('motorway', 'motorway_link') or tags.get('motorroad') == 'yes'
    bits = F_MOTO if restricted else (F_MOPED | F_SMALL | F_MOTO)
    mv = tags.get('motor_vehicle', tags.get('vehicle'))
    if tags.get('access') in NO or mv in NO:
        bits = 0
    mc = tags.get('motorcycle')
    if mc in YES:
        bits |= F_MOTO if restricted else (F_SMALL | F_MOTO)
    elif mc in NO:
        bits &= ~(F_SMALL | F_MOTO)
    mp = tags.get('moped')
    if mp in YES and not restricted:
        bits |= F_MOPED
    elif mp in NO:
        bits &= ~F_MOPED
    return bits


def oneway_of(tags, hw):
    v = tags.get('oneway')
    if v in ('yes', 'true', '1'):
        return 1
    if v in ('-1', 'reverse'):
        return -1
    if v == 'no':
        return 0
    if tags.get('junction') in ('roundabout', 'circular') or hw in ('motorway', 'motorway_link'):
        return 1
    return 0


def speed_of(tags, hw):
    v = tags.get('maxspeed', '')
    digits = ''.join(ch for ch in v.split(' ')[0] if ch.isdigit())
    if digits and 5 <= int(digits) <= 120 and 'mph' not in v:
        return int(digits)
    return DEFAULT_SPEED[hw]


def collect(pbf, bbox, tmp):
    """道路の way を読み、点の並びと属性を配列に集める。"""
    w, s, e, n = bbox
    refs = array('q')
    lons = array('i')
    lats = array('i')
    offs = array('q', [0])
    flags = array('H')
    oneway = array('b')
    speed = array('B')
    wids = array('q')
    extra = {'winfo': {}, 'junctions': [], 'tolls': []}
    fp = (osmium.FileProcessor(pbf)
          .with_locations('sparse_file_array,%s' % os.path.join(tmp, 'nodes.idx'))
          .with_filter(osmium.filter.KeyFilter('highway', 'barrier')))
    for o in fp:
        if o.is_node():
            loc = o.location
            if not loc.valid() or not (w <= loc.lon <= e and s <= loc.lat <= n):
                continue
            nm = o.tags.get('name:ja') or o.tags.get('name') or ''
            if o.tags.get('highway') == 'motorway_junction':
                extra['junctions'].append((o.id, nm, o.tags.get('ref') or ''))
            elif o.tags.get('barrier') == 'toll_booth':
                extra['tolls'].append((loc.lon, loc.lat, nm))
            continue
        if not o.is_way():
            continue
        tags = o.tags
        hw = tags.get('highway')
        if hw not in HIGHWAY_CLASS:
            continue
        bits = access_bits(tags, hw)
        if not bits:
            continue
        ids, xs, ys = [], [], []
        hit = False
        ok = True
        for nd in o.nodes:
            loc = nd.location
            if not loc.valid():
                ok = False
                break
            x, y = loc.lon, loc.lat
            ids.append(nd.ref)
            xs.append(int(round(x * 1e7)))
            ys.append(int(round(y * 1e7)))
            if not hit and w <= x <= e and s <= y <= n:
                hit = True
        if not ok or not hit or len(ids) < 2:
            continue
        f = bits | (HIGHWAY_CLASS[hw] << CLASS_SHIFT)
        if hw in ('motorway', 'motorway_link') or tags.get('motorroad') == 'yes':
            f |= F_MOTORWAY
        if tags.get('toll') == 'yes':
            f |= F_TOLL
        if tags.get('junction') in ('roundabout', 'circular'):
            f |= F_ROUNDABOUT
        refs.extend(ids)
        lons.extend(xs)
        lats.extend(ys)
        offs.append(len(refs))
        flags.append(f)
        oneway.append(oneway_of(tags, hw))
        speed.append(speed_of(tags, hw))
        wids.append(o.id)
        if f & (F_MOTORWAY | F_TOLL):
            dest = (tags.get('destination') or '').replace(';', '・')
            dref = (tags.get('destination:ref') or '').replace(';', '・')
            name = tags.get('name:ja') or tags.get('name') or tags.get('ref') or ''
            # 案内板（2026-12-11）: 路線番号（E1A・C3）、車線数、車線ごとの行き先（turn:lanes）、行き先の路線番号、車線ごとの方面
            ref = (tags.get('ref') or '').strip()
            ln = (tags.get('lanes') or '').strip()
            lanes = int(ln) if ln.isdigit() and 0 < int(ln) <= 8 else 0
            tl = (tags.get('turn:lanes') or '').strip()
            dl = (tags.get('destination:lanes') or '').strip()
            if name or dest or dref or ref or lanes or tl:
                extra['winfo'][len(wids) - 1] = (name, dest or dref, ref, lanes, tl, dref, dl)
    return (np.frombuffer(refs, np.int64), np.frombuffer(lons, np.int32), np.frombuffer(lats, np.int32),
            np.frombuffer(offs, np.int64), np.frombuffer(flags, np.uint16), np.frombuffer(oneway, np.int8),
            np.frombuffer(speed, np.uint8)), np.frombuffer(wids, np.int64), extra


def build(refs, lons, lats, offs, wflags, woneway, wspeed):
    """集めた way から、交差点を節点とする有向の道路網を作る。"""
    nways = len(offs) - 1
    uniq, first, inv, cnt = np.unique(refs, return_index=True, return_inverse=True, return_counts=True)
    is_node = cnt >= 2
    is_node[inv[offs[:-1]]] = True          # way の始点
    is_node[inv[offs[1:] - 1]] = True       # way の終点
    node_index = np.cumsum(is_node) - 1     # uniq の番号 → 節点の番号
    flag = is_node[inv]                     # 各点が節点か

    # 隣り合う点の距離（同じ way の中だけ意味がある）
    lon_r = np.radians(lons / 1e7)
    lat_r = np.radians(lats / 1e7)
    dx = np.diff(lon_r) * np.cos((lat_r[1:] + lat_r[:-1]) / 2)
    dy = np.diff(lat_r)
    d = np.sqrt(dx * dx + dy * dy) * R_EARTH
    cs = np.concatenate([[0.0], np.cumsum(d)])

    gp = np.nonzero(flag)[0]                              # 節点のある位置
    way_of = np.searchsorted(offs, gp, side='right') - 1  # その位置の way
    same = way_of[:-1] == way_of[1:]
    seg_first = gp[:-1][same]
    seg_last = gp[1:][same]
    seg_way = way_of[:-1][same]
    seg_len = cs[seg_last] - cs[seg_first]
    u = node_index[inv[seg_first]]
    v = node_index[inv[seg_last]]

    ow = woneway[seg_way]
    fwd = (ow >= 0) & (u != v)
    bwd = (ow <= 0) & (u != v)
    sid = np.arange(len(seg_first), dtype=np.int64)
    e_from = np.concatenate([u[fwd], v[bwd]])
    e_to = np.concatenate([v[fwd], u[bwd]])
    e_seg = np.concatenate([sid[fwd], sid[bwd]])
    e_flags = np.concatenate([wflags[seg_way[fwd]], wflags[seg_way[bwd]] | F_REVERSED]).astype(np.uint16)
    e_speed = np.concatenate([wspeed[seg_way[fwd]], wspeed[seg_way[bwd]]])
    e_len = np.round(np.concatenate([seg_len[fwd], seg_len[bwd]]) * 10).astype(np.uint32)

    order = np.argsort(e_from, kind='stable')
    nnodes = int(is_node.sum())
    csr = np.zeros(nnodes + 1, dtype=np.uint32)
    csr[1:] = np.cumsum(np.bincount(e_from, minlength=nnodes))

    node_pos = first[is_node]               # 各節点の座標を取る位置
    arrays = {
        'node_lon': lons[node_pos], 'node_lat': lats[node_pos],
        'csr_offset': csr,
        'edge_to': e_to[order].astype(np.uint32), 'edge_len_dm': e_len[order],
        'edge_flags': e_flags[order], 'edge_speed': e_speed[order].astype(np.uint8),
        'edge_seg': e_seg[order].astype(np.uint32),
        'seg_first': seg_first.astype(np.uint32), 'seg_last': seg_last.astype(np.uint32),
        'shape_lon': lons, 'shape_lat': lats,
    }
    stats = {'ways': int(nways), 'points': int(len(refs)), 'nodes': nnodes,
             'segments': int(len(seg_first)), 'edges': int(len(e_to))}
    # 曲がる向きの規制を区間に当てるための対応（配列には入れない）
    topo = {'node_osm': uniq[is_node], 'seg_way': seg_way, 'seg_u': u, 'seg_v': v}
    return arrays, stats, topo


# 曲がる向きの規制（OSM の type=restriction）。no_* はその曲がり方だけ、only_* はそれ以外を禁じる
NO_TURN = {'no_right_turn', 'no_left_turn', 'no_u_turn', 'no_straight_on'}
ONLY_TURN = {'only_right_turn', 'only_left_turn', 'only_straight_on'}
TWO_WHEEL = {'motorcycle', 'moped', 'motor_vehicle', 'vehicle'}


def restriction_of(tags):
    """二輪に効く規制の種類（no_* / only_*）。効かないもの・条件つきだけのものは None。"""
    r = tags.get('restriction:motorcycle') or tags.get('restriction')
    if r not in NO_TURN and r not in ONLY_TURN:
        return None
    exc = {x.strip() for x in tags.get('except', '').split(';')}
    if exc & TWO_WHEEL:
        return None
    return r


def read_restrictions(pbf):
    """[(種類, 入る way, 経由の node, 出る way)]。経由が way のもの（via が way）は使わない。"""
    out = []
    fp = osmium.FileProcessor(pbf, osmium.osm.RELATION).with_filter(osmium.filter.KeyFilter('type'))
    for o in fp:
        if o.tags.get('type') != 'restriction':
            continue
        r = restriction_of(o.tags)
        if r is None:
            continue
        fr = [m.ref for m in o.members if m.role == 'from' and m.type == 'w']
        to = [m.ref for m in o.members if m.role == 'to' and m.type == 'w']
        via = [m.ref for m in o.members if m.role == 'via']
        via_n = [m.ref for m in o.members if m.role == 'via' and m.type == 'n']
        if len(fr) != 1 or len(to) != 1 or len(via) != 1 or len(via_n) != 1:
            continue
        out.append((r, fr[0], via_n[0], to[0]))
    return out


def restriction_turns(rels, wids, topo):
    """規制を [経由の節点, 入る区間, 出る区間, only(0/1)] にする。way の端が経由の節点でないものは使わない。"""
    node_osm = topo['node_osm']
    seg_way, seg_u, seg_v = topo['seg_way'], topo['seg_u'], topo['seg_v']
    way_idx = {int(w): i for i, w in enumerate(wids.tolist())}
    by_way = {}
    for s, w in enumerate(seg_way.tolist()):
        by_way.setdefault(w, []).append(s)
    turns = []
    st = {'relations': len(rels), 'used': 0, 'no_way': 0, 'no_node': 0, 'not_end': 0}
    for r, fw, vn, tw in rels:
        if fw not in way_idx or tw not in way_idx:
            st['no_way'] += 1
            continue
        k = int(np.searchsorted(node_osm, vn))
        if k >= len(node_osm) or node_osm[k] != vn:
            st['no_node'] += 1
            continue

        def touching(w):
            return [s for s in by_way.get(way_idx[w], []) if seg_u[s] == k or seg_v[s] == k]

        fs, ts = touching(fw), touching(tw)
        # 経由の節点が way の途中だと、どちら側から入るか決まらない（OSM の決まりでは端）
        if len(fs) != 1 or len(ts) != 1:
            st['not_end'] += 1
            continue
        turns.append([k, fs[0], ts[0], 1 if r in ONLY_TURN else 0])
        st['used'] += 1
    turns.sort()
    return turns, st


def motorway_info(extra, topo):
    """高速・有料道路の案内の表（motorway.json の中身。source は呼ぶ側で足す）と件数。"""
    names, index = [], {}

    def ix(text):
        if not text:
            return -1
        if text not in index:
            index[text] = len(names)
            names.append(text)
        return index[text]

    segs = []
    winfo = extra['winfo']
    for sid, wi in enumerate(topo['seg_way'].tolist()):
        if wi in winfo:
            name, dest, ref, lanes, tl, dref, dl = winfo[wi]
            segs.append([sid, ix(name), ix(dest), ix(ref), lanes, ix(tl), ix(dref), ix(dl)])
    node_osm = topo['node_osm']
    junctions, off = [], 0
    for osm_id, name, ref in extra['junctions']:
        k = int(np.searchsorted(node_osm, osm_id))
        if k < len(node_osm) and node_osm[k] == osm_id:
            junctions.append([k, ix(name), ref])
        else:
            off += 1   # 道路網の節点でない（道の途中に置かれた）もの
    junctions.sort()
    tolls = sorted([int(round(x * 1e5)), int(round(y * 1e5)), ix(nm)] for x, y, nm in extra['tolls'])
    st = {'segs': len(segs), 'junctions': len(junctions), 'junctions_not_node': off, 'tolls': len(tolls)}
    return {'names': names, 'segs': segs, 'junctions': junctions, 'tolls': tolls}, st


def write_split(path, arrays, header, part, part_mib):
    """part を書いて gzip し、part_mib ごとに切る（path.gz.000, .001, …）。端末はつなげてから解く。"""
    write_graph(path, arrays, header, part)
    with open(path, 'rb') as fi, gzip.open(path + '.gz', 'wb', compresslevel=9) as fo:
        shutil.copyfileobj(fi, fo)
    info = {'bytes_raw': os.path.getsize(path), 'bytes_gz': os.path.getsize(path + '.gz'), 'parts': []}
    h = hashlib.sha256()
    size = int(part_mib * 1024 * 1024)
    with open(path + '.gz', 'rb') as f:
        i = 0
        while True:
            chunk = f.read(size)
            if not chunk:
                break
            h.update(chunk)
            name = '%s.gz.%03d' % (os.path.basename(path), i)
            with open(os.path.join(os.path.dirname(path), name), 'wb') as fo:
                fo.write(chunk)
            info['parts'].append(name)
            i += 1
    info['sha256_gz'] = h.hexdigest()
    os.remove(path)
    os.remove(path + '.gz')
    return info


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('pbf')
    ap.add_argument('out')
    ap.add_argument('--bbox', required=True, help='西,南,東,北（度）')
    ap.add_argument('--tmp', default=None)
    ap.add_argument('--part-mib', type=float, default=20.0, help='1 ファイルの上限（MiB）')
    a = ap.parse_args(argv)
    bbox = [float(v) for v in a.bbox.split(',')]
    os.makedirs(a.out, exist_ok=True)
    tmp = a.tmp or tempfile.mkdtemp(prefix='graph_')
    t0 = time.time()
    try:
        cols = collect(a.pbf, bbox, tmp)
    finally:
        idx = os.path.join(tmp, 'nodes.idx')
        if os.path.exists(idx):
            os.remove(idx)
        if a.tmp is None:
            shutil.rmtree(tmp, ignore_errors=True)
    t1 = time.time()
    cols, wids, extra = cols
    arrays, stats, topo = build(*cols)
    rels = read_restrictions(a.pbf)
    turns, tstats = restriction_turns(rels, wids, topo)
    header = {'bbox': bbox, 'built': time.strftime('%Y-%m-%dT%H:%M:%S%z'), **stats}
    stats['files'] = {}
    for part, name in (('core', 'graph.bin'), ('shape', 'shape.bin')):
        stats['files'][part] = write_split(os.path.join(a.out, name), arrays, header, part, a.part_mib)
    stats['sec_read'] = round(t1 - t0, 1)
    stats['sec_build'] = round(time.time() - t1, 1)
    stats['turns'] = tstats
    with open(os.path.join(a.out, 'graph.json'), 'w') as f:
        json.dump(stats, f, ensure_ascii=False, indent=1)
    with open(os.path.join(a.out, 'turns.json'), 'w') as f:
        json.dump({'source': {'graph_core_sha256': stats['files']['core']['sha256_gz']}, 'turns': turns}, f,
                  separators=(',', ':'))
    mw, mstats = motorway_info(extra, topo)
    with open(os.path.join(a.out, 'motorway.json'), 'w', encoding='utf-8') as f:
        json.dump({'source': {'graph_core_sha256': stats['files']['core']['sha256_gz']}, **mw}, f,
                  ensure_ascii=False, separators=(',', ':'))
    print('高速・有料道路の案内: %s' % mstats)
    print('曲がる向きの規制: %s' % tstats)
    print('道路網: way %(ways)d / 点 %(points)d / 節点 %(nodes)d / 区間 %(segments)d / 有向 %(edges)d' % stats)
    for part, info in stats['files'].items():
        print('%s: 圧縮前 %.1f MB / gzip %.1f MB / %d 個に分割'
              % (part, info['bytes_raw'] / 1e6, info['bytes_gz'] / 1e6, len(info['parts'])))
    print('読み %.0f 秒・組み立て %.0f 秒' % (stats['sec_read'], stats['sec_build']))
    return 0

if __name__ == '__main__':
    sys.exit(main())
