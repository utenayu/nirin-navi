# -*- coding: utf-8 -*-
"""経路探索用の道路網の保存形式（v0）。画面側の読み出し（web/src/route/graph.ts）と同じ形。

並び（すべてリトルエンディアン）:
  0..3   b'NVG0'
  4..7   見出し JSON の長さ（uint32）
  8..    見出し JSON（UTF-8）。arrays に配列の名前・型・個数を順に書く
  以降   配列を順に置く。各配列の先頭は 8 バイト境界にそろえる

座標は 1e-7 度の整数（int32）。長さは 0.1 m 単位（uint32）。
"""
import json
import struct

import numpy as np

MAGIC = b'NVG0'

# 区間の印（uint16）
F_MOPED = 1 << 0       # 原付一種が通れる
F_SMALL = 1 << 1       # 原付二種が通れる
F_MOTO = 1 << 2        # 126cc 以上が通れる
F_MOTORWAY = 1 << 3    # 高速道路・自動車専用道路
F_TOLL = 1 << 4        # 有料
F_ROUNDABOUT = 1 << 5  # 環状交差点
F_REVERSED = 1 << 6    # way の向きと逆に進む区間（形の点を逆順に読む）
CLASS_SHIFT = 8        # 8..11 ビットに道路の種類の番号

FLAG_NAMES = {'MOPED': F_MOPED, 'SMALL': F_SMALL, 'MOTO': F_MOTO, 'MOTORWAY': F_MOTORWAY,
              'TOLL': F_TOLL, 'ROUNDABOUT': F_ROUNDABOUT, 'REVERSED': F_REVERSED}

HIGHWAY_CLASS = {
    'motorway': 1, 'motorway_link': 2, 'trunk': 3, 'trunk_link': 4, 'primary': 5, 'primary_link': 6,
    'secondary': 7, 'secondary_link': 8, 'tertiary': 9, 'tertiary_link': 10, 'unclassified': 11,
    'residential': 12, 'living_street': 13, 'road': 14, 'service': 15,
}

# 配列の並び（名前, numpy の型）。画面側も見出しの arrays の順に読む。
# core は経路探索に使う核（端末が最初に読む）、shape は線を描くための形（後から読む）
LAYOUTS = {
    'core': [
        ('node_lon', 'int32'), ('node_lat', 'int32'),
        ('csr_offset', 'uint32'),
        ('edge_to', 'uint32'), ('edge_len_dm', 'uint32'), ('edge_flags', 'uint16'), ('edge_speed', 'uint8'),
        ('edge_seg', 'uint32'),
    ],
    'shape': [
        ('seg_first', 'uint32'), ('seg_last', 'uint32'),
        ('shape_lon', 'int32'), ('shape_lat', 'int32'),
    ],
}


def write_graph(path, arrays, header, part='core'):
    """arrays: 名前 → numpy 配列。header: 見出しに足す項目。part: LAYOUTS のどれを書くか。"""
    layout = LAYOUTS[part]
    meta = dict(header)
    meta['format'] = 'NVG0'
    meta['part'] = part
    meta['flags'] = FLAG_NAMES
    meta['class_shift'] = CLASS_SHIFT
    meta['highway_class'] = HIGHWAY_CLASS
    meta['arrays'] = [{'name': n, 'dtype': t, 'count': int(len(arrays[n]))} for n, t in layout]
    hj = json.dumps(meta, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    with open(path, 'wb') as f:
        f.write(MAGIC)
        f.write(struct.pack('<I', len(hj)))
        f.write(hj)
        pos = 8 + len(hj)
        for n, t in layout:
            pad = (-pos) % 8
            f.write(b'\0' * pad)
            pos += pad
            a = np.ascontiguousarray(arrays[n], dtype=np.dtype(t).newbyteorder('<'))
            b = a.tobytes()
            f.write(b)
            pos += len(b)


def read_graph(path):
    """write_graph の逆。戻り値: (見出し dict, 名前 → numpy 配列)"""
    with open(path, 'rb') as f:
        buf = f.read()
    if buf[:4] != MAGIC:
        raise ValueError('道路網のファイルではない')
    (hl,) = struct.unpack('<I', buf[4:8])
    meta = json.loads(buf[8:8 + hl].decode('utf-8'))
    pos = 8 + hl
    out = {}
    for a in meta['arrays']:
        pos += (-pos) % 8
        dt = np.dtype(a['dtype']).newbyteorder('<')
        n = a['count'] * dt.itemsize
        out[a['name']] = np.frombuffer(buf, dtype=dt, count=a['count'], offset=pos)
        pos += n
    return meta, out
