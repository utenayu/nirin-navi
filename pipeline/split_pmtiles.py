# -*- coding: utf-8 -*-
"""PMTiles を区画ファイル（1 つ 20 MiB 以下）に分ける。

理由: Cloudflare Pages は 1 ファイル 25 MiB まで、かつ Range 要求に 206 を返さない（全体を返す）。
そこで地図を小さな PMTiles に分け、端末は区画ファイルを丸ごと取り寄せて中から読む（保存すれば電波が無くても使える）。

出力（OUT の下）:
  base.pmtiles         z0..base_max の全部と、分けた区画の「要」の 1 枚
  s/{z}-{x}-{y}.pmtiles 区画（z が区画の深さ以上のタイル）
  manifest.json        端末がタイルの置き場所を引く表（lookup() と同じ規則を画面側でも使う）

使い方: python pipeline/split_pmtiles.py 入力.pmtiles 出力フォルダ [--limit-mib 20] [--base-max 9]
"""
import argparse
import json
import os
import sys

from pmtiles.reader import MmapSource, Reader, all_tiles
from pmtiles.tile import zxy_to_tileid
from pmtiles.writer import Writer

MIB = 1024 * 1024


def key(z, x, y):
    return '%d/%d/%d' % (z, x, y)


def ancestor(z, x, y, s):
    """タイル (z,x,y) の、深さ s での祖先（s <= z）。"""
    d = z - s
    return s, x >> d, y >> d


def plan(tiles, base_max, limit, max_split):
    """タイルの一覧 [(z,x,y,bytes)] を base と区画に振り分ける。

    戻り値: base（[(z,x,y)]）、shards（{区画キー: [(z,x,y)]}）、split（分けた区画キーの集合）
    規則: z <= base_max は base。それ以外は深さ base_max+1 の祖先ごとにまとめ、合計が limit を超えたら
    4 つの子に分ける（分けた区画の要のタイル＝深さちょうどの 1 枚は base へ）。max_split より深くは分けない。
    """
    size = {}
    base = []
    groups = {}
    s0 = base_max + 1
    for z, x, y, n in tiles:
        size[(z, x, y)] = n
        if z <= base_max:
            base.append((z, x, y))
        else:
            groups.setdefault(ancestor(z, x, y, s0), []).append((z, x, y))
    shards = {}
    split = set()
    stack = list(groups.items())
    while stack:
        k, members = stack.pop()
        total = sum(size[t] for t in members)
        if total <= limit or k[0] >= max_split:
            shards[key(*k)] = members
            continue
        split.add(key(*k))
        child = {}
        for t in members:
            if t[0] == k[0]:
                base.append(t)
            else:
                child.setdefault(ancestor(t[0], t[1], t[2], k[0] + 1), []).append(t)
        stack.extend(child.items())
    return base, shards, split


def lookup(manifest, z, x, y):
    """タイルの入ったファイル名を返す（無ければ None）。画面側（web/src/map/shards.ts）も同じ規則。"""
    if z <= manifest['base_max_zoom']:
        return manifest['base']
    s = manifest['base_max_zoom'] + 1
    while s <= z:
        k = key(*ancestor(z, x, y, s))
        if k in manifest['shards']:
            return manifest['shards'][k]['file']
        if k in manifest['split_set']:
            if z == s:
                return manifest['base']
            s += 1
            continue
        return None
    return None


def write_file(path, src_header, metadata, items, get):
    """items [(z,x,y)] を tile_id の順に書く。"""
    ids = sorted((zxy_to_tileid(z, x, y), (z, x, y)) for z, x, y in items)
    header = dict(src_header)
    with open(path, 'wb') as f:
        w = Writer(f)
        for tid, zxy in ids:
            w.write_tile(tid, get(zxy))
        w.finalize(header, metadata)
    return os.path.getsize(path)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('out')
    ap.add_argument('--limit-mib', type=float, default=20.0)
    ap.add_argument('--base-max', type=int, default=9)
    ap.add_argument('--max-split', type=int, default=14)
    a = ap.parse_args(argv)

    os.makedirs(os.path.join(a.out, 's'), exist_ok=True)
    with open(a.src, 'rb') as f:
        get_bytes = MmapSource(f)
        rd = Reader(get_bytes)
        header = rd.header()
        metadata = rd.metadata()
        data = {}
        tiles = []
        for (z, x, y), b in all_tiles(get_bytes):
            data[(z, x, y)] = bytes(b)
            tiles.append((z, x, y, len(b)))

    limit = int(a.limit_mib * MIB)
    # 見出し・目次・説明の分の余白（上限の 5% か 64 KiB の小さいほう）
    margin = min(64 * 1024, int(limit * 0.05))
    base, shards, split = plan(tiles, a.base_max, limit - margin, a.max_split)

    manifest = {
        'version': 1,
        'base': 'base.pmtiles',
        'base_max_zoom': a.base_max,
        'max_zoom': max(t[0] for t in tiles),
        'limit_bytes': limit,
        'shards': {},
        'split': sorted(split),
        'tile_type': int(header['tile_type'].value if hasattr(header['tile_type'], 'value') else header['tile_type']),
        'tile_compression': int(header['tile_compression'].value
                                if hasattr(header['tile_compression'], 'value') else header['tile_compression']),
        'bounds': [header['min_lon_e7'] / 1e7, header['min_lat_e7'] / 1e7,
                   header['max_lon_e7'] / 1e7, header['max_lat_e7'] / 1e7],
    }
    sizes = {}
    sizes['base.pmtiles'] = write_file(os.path.join(a.out, 'base.pmtiles'), header, metadata, base, data.get)
    for k, members in sorted(shards.items()):
        name = 's/%s.pmtiles' % k.replace('/', '-')
        n = write_file(os.path.join(a.out, name), header, metadata, members, data.get)
        sizes[name] = n
        manifest['shards'][k] = {'file': name, 'bytes': n, 'tiles': len(members)}
    manifest['base_bytes'] = sizes['base.pmtiles']
    with open(os.path.join(a.out, 'manifest.json'), 'w') as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(',', ':'))

    # 確かめ: 全部のタイルが lookup で正しいファイルに入っている
    manifest['split_set'] = set(manifest['split'])
    where = {}
    for name, members in [('base.pmtiles', base)] + [(manifest['shards'][k]['file'], m) for k, m in shards.items()]:
        for t in members:
            if t in where:
                raise SystemExit('タイルが 2 か所に入った: %s' % (t,))
            where[t] = name
    for z, x, y, _ in tiles:
        got = lookup(manifest, z, x, y)
        if got != where.get((z, x, y)):
            raise SystemExit('引き先が違う: %s -> %s（正しくは %s）' % ((z, x, y), got, where.get((z, x, y))))
    big = max(sizes.values())
    over = [n for n, s in sizes.items() if s > limit]
    print('タイル %d 枚 / ファイル %d 個（base 1・区画 %d）/ 分けた区画 %d / 最大 %.2f MiB / 合計 %.2f MiB'
          % (len(tiles), len(sizes), len(shards), len(split), big / MIB, sum(sizes.values()) / MIB))
    if over:
        print('上限を超えたファイル: %s' % over)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
