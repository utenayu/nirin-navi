# -*- coding: utf-8 -*-
"""JARTIC 交通規制情報（拡張版標準フォーマット k_2.1）を読み、二輪の区分ごとの条件に整理して、
OSM の道路網（pipeline/build_graph.py の出力）の区間に照合する。

使い方:
  python pipeline/jartic.py JARTIC.zip 道路網のフォルダ 出力フォルダ [--cell 0.1]

出力:
  出力フォルダ/manifest.json        各升（経度・緯度 cell 度）のファイル名と件数、照合の集計
  出力フォルダ/c/{ix}_{iy}.json     その升の警告用データ（画面が現在地のまわりの升を読む）

区分の印（道路網の F_MOPED など同じ）: 1=原付一種 2=原付二種 4=126cc 以上
"""
import argparse
import csv
import gzip
import io
import json
import math
import os
import sys
import time
import zipfile
from collections import Counter, defaultdict

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from graph_format import CLASS_SHIFT, F_MOTORWAY, F_REVERSED, HIGHWAY_CLASS, MAGIC  # noqa: E402

MOPED, SMALL, MOTO = 1, 2, 4
ALL = MOPED | SMALL | MOTO

# 列の番号（0 から。CSV の見出しで確かめる: check_header）
COL = {
    'kind': 11, 'shape': 12, 'name': 13, 'key': 20, 'coords': 23, 'dir_code': 39,
    'target': 40, 'exclude': 85, 'cond': 130, 'content': 131, 'length': 132, 'side': 135,
    'speed': 137, 'lanes': 140,
}
HEADER_EXPECT = {11: '共通規制種別コード', 12: '点・線・面コード', 20: 'ユニークキー', 23: '規制場所の経度緯度',
                 39: '指定・禁止方向の別コード', 40: '対象期間1_開始', 85: '除外期間1_開始', 137: '速度',
                 140: '車両通行帯数'}

KINDS = {'5': '車両通行止め', '11': '一方通行', '20': '車両通行帯', '55': '二段階右折', '56': '小回り',
         '58': '進行方向別通行区分', '63': '一時停止', '98': '信号機', '112': '最高速度'}

PLACEHOLDER_D = '100000000000000'   # 対象コード 44「その他」。時間・曜日だけの組に入る仮の値として使われている

ZEN = str.maketrans('０１２３４５６７８９', '0123456789')


def check_header(head):
    bad = [(i, head[i] if i < len(head) else None, want) for i, want in HEADER_EXPECT.items()
           if i >= len(head) or head[i] != want]
    if bad:
        raise ValueError('JARTIC の CSV の列が想定と違います: %r' % bad)


def iter_rows(zip_path, kinds=KINDS):
    """必要な種別の行だけを返す（Shift-JIS の CSV を ZIP から直接読む）。"""
    zf = zipfile.ZipFile(zip_path)
    names = [n for n in zf.namelist() if n.lower().endswith('.csv')]
    if len(names) != 1:
        raise ValueError('ZIP の中の CSV が 1 個でない: %r' % names)
    with zf.open(names[0]) as raw:
        rd = csv.reader(io.TextIOWrapper(raw, encoding='cp932', newline=''))
        head = next(rd)
        check_header(head)
        for r in rd:
            if r[COL['kind']] in kinds:
                yield r


# ---- 車種 -------------------------------------------------------------------

def _digit(code, n):
    """対象コード（10 進の 0/1 の並び）の右から n 桁目（1 から）が 1 か。"""
    code = code.strip()
    return len(code) >= n and code[-n] == '1'


def vehicle_mask(a, b, c, d):
    """対象コードのカテゴリ A〜D から、当てはまる二輪の区分の印。
    戻り値: (印, 何か指定があったか)。仮の値「その他」だけのときは指定なし。"""
    mask = 0
    given = False
    if a.strip():
        given = True
        if _digit(a, 1):          # 1 車両
            mask |= ALL
        if _digit(a, 2):          # 10 自動車（自動二輪を含み、原付を含まない）
            mask |= SMALL | MOTO
    if b.strip() or c.strip():
        given = True              # 大型・バス・貨物・特殊。二輪は含まない
    if d.strip() and d.strip() != PLACEHOLDER_D:
        given = True
        if _digit(d, 1):          # 1 二輪（自動二輪＋原付）
            mask |= ALL
        if _digit(d, 2):          # 10 自二輪（大型・普通自動二輪。小型二輪を含む）
            mask |= SMALL | MOTO
        if _digit(d, 4):          # 1000 原付（一般原動機付自転車）
            mask |= MOPED
        if _digit(d, 5):          # 10000 小二輪（125cc 以下の普通自動二輪）
            mask |= SMALL
    return mask, given


def _num(s):
    s = s.strip()
    return int(s) if s.isdigit() else None


def condition_sets(r, base):
    """対象（base=40）または除外（base=85）の 5 組を読む。
    戻り値: [(期間 or None, 時間 or None, 曜日コード or None, 車種の印, 車種の指定があったか)]"""
    out = []
    for k in range(5):
        b = base + 9 * k
        p0, p1 = _num(r[b]), _num(r[b + 1])
        t0, t1 = _num(r[b + 2]), _num(r[b + 3])
        wd = r[b + 4].strip() or None
        mask, given = vehicle_mask(*r[b + 5:b + 9])
        period = (p0, p1) if p0 or p1 else None
        tm = (t0, t1) if (t0 or t1) and not (t0 == 0 and t1 == 2400) and not (t0 == t1) else None
        if period is None and tm is None and wd is None and not given and not (t0 == 0 and t1 == 2400):
            continue
        out.append((period, tm, wd, mask, given))
    return out


def make_rule(r):
    """行の対象・除外から、画面が使う条件 {m: 区分の印, w: 時間の窓 or None, x: 除外の窓, q: 判断できない理由}。
    w は [開始 hhmm, 終了 hhmm, 曜日コード]（曜日コード 0=毎日）の並び。None はいつも。"""
    tgt = condition_sets(r, COL['target'])
    exc = condition_sets(r, COL['exclude'])
    issues = []
    vmask = 0
    vgiven = False
    windows = []
    for period, tm, wd, mask, given in tgt:
        if given:
            vgiven = True
            vmask |= mask
        if period:
            issues.append('対象期間')
        if tm or (wd and wd not in ('9',)):
            windows.append([tm[0] if tm else 0, tm[1] if tm else 2400, _weekday(wd)])
    if not vgiven:
        vmask = ALL               # 車種の指定なし＝車両すべて
    xmask = 0
    xwindows = []
    for period, tm, wd, mask, given in exc:
        if period:
            issues.append('除外期間')
        if given and mask:
            if tm or (wd and wd != '9'):
                xwindows.append([tm[0] if tm else 0, tm[1] if tm else 2400, _weekday(wd), mask])
            else:
                xmask |= mask
        elif not given and (tm or (wd and wd != '9')):
            # 車種の指定のない除外の時間（例: 日曜・休日を除く）
            xwindows.append([tm[0] if tm else 0, tm[1] if tm else 2400, _weekday(wd), ALL])
    if r[COL['cond']].strip():
        issues.append('規制条件の文字')
    rule = {'m': vmask & ~xmask & ALL, 'w': windows or None}
    if xwindows:
        rule['x'] = xwindows
    if issues:
        rule['q'] = sorted(set(issues))
    return rule


def _weekday(wd):
    """曜日コード。9（説明書に無い。終日の行に付くので毎日とみる・未確認）と空は 0=毎日。"""
    if wd in (None, '', '9'):
        return 0
    return int(wd) if wd.isdigit() else 99


# ---- 座標 -------------------------------------------------------------------

def parse_coords(s):
    """「経度 緯度;経度 緯度」→ [(lon, lat)]。区間の区切り「/」は別の線として返す。"""
    lines = []
    for part in s.split('/'):
        pts = []
        for p in part.split(';'):
            p = p.strip()
            if not p:
                continue
            xy = p.split()
            if len(xy) != 2:
                continue
            try:
                pts.append((float(xy[0]), float(xy[1])))
            except ValueError:
                continue
        if pts:
            lines.append(pts)
    return lines


class Proj:
    """狭い範囲の正距円筒の投影（m）。"""

    def __init__(self, lon0, lat0):
        self.lon0, self.lat0 = lon0, lat0
        self.kx = 111320.0 * math.cos(math.radians(lat0))
        self.ky = 110574.0

    def xy(self, lon, lat):
        return (np.asarray(lon) - self.lon0) * self.kx, (np.asarray(lat) - self.lat0) * self.ky

    def lonlat(self, x, y):
        return np.asarray(x) / self.kx + self.lon0, np.asarray(y) / self.ky + self.lat0


def bearing(dx, dy):
    """北 0・時計回りの方位（度）。"""
    return (np.degrees(np.arctan2(dx, dy)) + 360.0) % 360.0


# ---- 道路網と空間の索引 --------------------------------------------------------

def load_graph_part(graph_dir, part):
    meta = json.load(open(os.path.join(graph_dir, 'graph.json'), encoding='utf-8'))
    info = meta['files'][part]
    gz = b''.join(open(os.path.join(graph_dir, p), 'rb').read() for p in info['parts'])
    buf = gzip.decompress(gz)
    if buf[:4] != MAGIC:
        raise ValueError('道路網のファイルではない: %s' % part)
    import struct
    (hl,) = struct.unpack('<I', buf[4:8])
    head = json.loads(buf[8:8 + hl].decode('utf-8'))
    pos = 8 + hl
    out = {}
    for a in head['arrays']:
        pos += (-pos) % 8
        dt = np.dtype(a['dtype']).newbyteorder('<')
        out[a['name']] = np.frombuffer(buf, dtype=dt, count=a['count'], offset=pos)
        pos += a['count'] * dt.itemsize
    return out


class Graph:
    """照合に使う道路網: 区間（交差点の間）の形・両端の節点・道路の種類。"""

    def __init__(self, core, shape, proj):
        self.proj = proj
        n_nodes = len(core['node_lon'])
        frm = np.repeat(np.arange(n_nodes, dtype=np.int64), np.diff(core['csr_offset'].astype(np.int64)))
        to = core['edge_to'].astype(np.int64)
        seg = core['edge_seg'].astype(np.int64)
        rev = (core['edge_flags'] & F_REVERSED) != 0
        nseg = len(shape['seg_first'])
        self.seg_u = np.full(nseg, -1, np.int64)
        self.seg_v = np.full(nseg, -1, np.int64)
        self.seg_u[seg[~rev]] = frm[~rev]
        self.seg_v[seg[~rev]] = to[~rev]
        self.seg_u[seg[rev]] = to[rev]
        self.seg_v[seg[rev]] = frm[rev]
        self.seg_cls = np.zeros(nseg, np.int64)
        self.seg_cls[seg] = (core['edge_flags'].astype(np.int64) >> CLASS_SHIFT) & 15
        # 高速道路・自動車専用道路の区間（アプリの F_MOTORWAY と同じ。motorroad=yes の一般の種別も入る）
        self.seg_mw = np.zeros(nseg, bool)
        self.seg_mw[seg] = (core['edge_flags'] & F_MOTORWAY) != 0
        # 通れる向き: 1=形の順 2=逆順
        self.seg_dirs = np.zeros(nseg, np.int64)
        np.bitwise_or.at(self.seg_dirs, seg, np.where(rev, 2, 1))
        self.seg_first = shape['seg_first'].astype(np.int64)
        self.seg_last = shape['seg_last'].astype(np.int64)
        self.sx, self.sy = proj.xy(shape['shape_lon'] / 1e7, shape['shape_lat'] / 1e7)
        self.nx, self.ny = proj.xy(core['node_lon'] / 1e7, core['node_lat'] / 1e7)
        # 節点の次数（つながる区間の数。自分に戻る区間は除く）
        ok = (self.seg_u >= 0) & (self.seg_u != self.seg_v)
        self.degree = np.bincount(np.concatenate([self.seg_u[ok], self.seg_v[ok]]), minlength=n_nodes)
        # 区間の形の小片（隣り合う形の点の組）
        counts = self.seg_last - self.seg_first
        self.p_seg = np.repeat(np.arange(nseg, dtype=np.int64), counts)
        starts = np.repeat(self.seg_first, counts)
        within = np.arange(len(self.p_seg)) - np.repeat(np.cumsum(counts) - counts, counts)
        self.p_i = starts + within
        self.p_x1, self.p_y1 = self.sx[self.p_i], self.sy[self.p_i]
        self.p_x2, self.p_y2 = self.sx[self.p_i + 1], self.sy[self.p_i + 1]
        seglen = np.hypot(self.p_x2 - self.p_x1, self.p_y2 - self.p_y1)
        # 区間の始点から各小片の始点までの長さ
        cum = np.cumsum(seglen)
        seg_start_cum = np.zeros(nseg)
        first_piece = np.cumsum(counts) - counts
        nonzero = counts > 0
        seg_start_cum[nonzero] = (cum - seglen)[first_piece[nonzero]]
        self.p_off = (cum - seglen) - seg_start_cum[self.p_seg]
        self.p_len = seglen
        self.seg_len = np.zeros(nseg)
        np.add.at(self.seg_len, self.p_seg, seglen)
        self.index = PieceIndex(self.p_x1, self.p_y1, self.p_x2, self.p_y2)


class PieceIndex:
    """線分の格子の索引。query は点のまわり r m の線分の番号を返す。"""

    def __init__(self, x1, y1, x2, y2, cell=50.0):
        self.cell = cell
        cx0 = np.floor(np.minimum(x1, x2) / cell).astype(np.int64)
        cx1 = np.floor(np.maximum(x1, x2) / cell).astype(np.int64)
        cy0 = np.floor(np.minimum(y1, y2) / cell).astype(np.int64)
        cy1 = np.floor(np.maximum(y1, y2) / cell).astype(np.int64)
        nx = cx1 - cx0 + 1
        ny = cy1 - cy0 + 1
        n = nx * ny
        pid = np.repeat(np.arange(len(x1), dtype=np.int64), n)
        k = np.arange(n.sum()) - np.repeat(np.cumsum(n) - n, n)
        cx = np.repeat(cx0, n) + k % np.repeat(nx, n)
        cy = np.repeat(cy0, n) + k // np.repeat(nx, n)
        key = cx * 1_000_003 + cy
        order = np.argsort(key, kind='stable')
        self.keys = key[order]
        self.pids = pid[order]

    def query(self, x, y, r):
        c = self.cell
        out = []
        for cx in range(int(math.floor((x - r) / c)), int(math.floor((x + r) / c)) + 1):
            for cy in range(int(math.floor((y - r) / c)), int(math.floor((y + r) / c)) + 1):
                k = cx * 1_000_003 + cy
                a = np.searchsorted(self.keys, k, 'left')
                b = np.searchsorted(self.keys, k, 'right')
                if b > a:
                    out.append(self.pids[a:b])
        if not out:
            return np.zeros(0, np.int64)
        return np.unique(np.concatenate(out))


def point_to_pieces(g, ids, x, y):
    """点から線分への距離と、線分の上の位置（0..1）。"""
    x1, y1, x2, y2 = g.p_x1[ids], g.p_y1[ids], g.p_x2[ids], g.p_y2[ids]
    dx, dy = x2 - x1, y2 - y1
    l2 = dx * dx + dy * dy
    t = np.where(l2 > 0, ((x - x1) * dx + (y - y1) * dy) / np.where(l2 > 0, l2, 1), 0.0)
    t = np.clip(t, 0.0, 1.0)
    px, py = x1 + t * dx, y1 + t * dy
    return np.hypot(x - px, y - py), t


MOTORWAY_CLS = {HIGHWAY_CLASS['motorway'], HIGHWAY_CLASS['motorway_link']}
LINE_NO_MOTORWAY = ('11', '5')  # 高速に当てない線の種別（一方通行・通行止め）
SPEED_SURFACE_MAX = 50   # これ以下の最高速度が高速に当たったら、一般道に当て直せるかを見る（高速の本線は 60 以上が普通）
SURFACE_COVER = 0.8      # 高速を除いて当て直したとき、線の点のこの割合以上が一般道に重なれば一般道の規制とみる
# 出入口（*_link）だけに当たった線は当て直さない（ランプは横の一般道と並んで下りるので、ランプの 40 キロを一般道へ移してしまう）
LINK_CLS = {v for k, v in HIGHWAY_CLASS.items() if k.endswith('_link')}


def match_point(g, x, y, maxd, exclude_cls=MOTORWAY_CLS):
    """いちばん近い区間。戻り値 dict（区間・距離・区間の始点からの長さ・小片の向き）か None。"""
    ids = g.index.query(x, y, maxd)
    if len(ids) == 0:
        return None
    if exclude_cls:
        ids = ids[~np.isin(g.seg_cls[g.p_seg[ids]], list(exclude_cls))]
        if len(ids) == 0:
            return None
    d, t = point_to_pieces(g, ids, x, y)
    j = int(np.argmin(d))
    if d[j] > maxd:
        return None
    p = int(ids[j])
    s = int(g.p_seg[p])
    return {'seg': s, 'dist': float(d[j]), 'off': float(g.p_off[p] + t[j] * g.p_len[p]),
            'dx': float(g.p_x2[p] - g.p_x1[p]), 'dy': float(g.p_y2[p] - g.p_y1[p]),
            'x': float(g.p_x1[p] + t[j] * (g.p_x2[p] - g.p_x1[p])),
            'y': float(g.p_y1[p] + t[j] * (g.p_y2[p] - g.p_y1[p]))}


def densify(xs, ys, step):
    """線を step m ごとの点と、その点での向き（単位ベクトル）にする。"""
    px, py, tx, ty = [], [], [], []
    for i in range(len(xs) - 1):
        dx, dy = xs[i + 1] - xs[i], ys[i + 1] - ys[i]
        L = math.hypot(dx, dy)
        if L < 1e-6:
            continue
        n = max(1, int(math.ceil(L / step)))
        for k in range(n):
            f = (k + 0.5) / n
            px.append(xs[i] + f * dx)
            py.append(ys[i] + f * dy)
            tx.append(dx / L)
            ty.append(dy / L)
    return np.array(px), np.array(py), np.array(tx), np.array(ty)


def match_line(g, xs, ys, step=5.0, maxd=15.0, max_angle=35.0, no_motorway=False):
    """線を道路網の区間に合わせる。no_motorway なら高速道路・自動車専用道路の区間には当てない
    （一般道の一方通行・通行止めが、真上の高架の高速に当たって高速を止めない。2026-12-11 の模擬走行で、
    新堀川沿いの一方通行が名古屋高速 3 号大高線を止め、高速の辺 74 本が通れない扱いだった）。
    戻り値: (区間ごとの {seg: (当たった点の数, 向きの和)}, 点の数, 当たった点の数)
    向きの和が正なら線は区間の形の順と同じ向き。
    点を索引の升ごとにまとめ、その升とまわりの升の小片だけと比べる（長い線でも表が大きくならない）。"""
    px, py, tx, ty = densify(xs, ys, step)
    if len(px) == 0:
        return {}, 0, 0
    c = g.index.cell
    assert maxd <= c, '升の大きさより遠くは探さない'
    cos_lim = math.cos(math.radians(max_angle))
    ccx = np.floor(px / c).astype(np.int64)
    ccy = np.floor(py / c).astype(np.int64)
    cell_key = ccx * 1_000_003 + ccy
    hits = {}
    matched = 0
    for key in np.unique(cell_key):
        sel = np.nonzero(cell_key == key)[0]
        cx, cy = int(ccx[sel[0]]), int(ccy[sel[0]])
        ids = []
        for ox in (-1, 0, 1):
            for oy in (-1, 0, 1):
                k = (cx + ox) * 1_000_003 + (cy + oy)
                a = np.searchsorted(g.index.keys, k, 'left')
                b = np.searchsorted(g.index.keys, k, 'right')
                if b > a:
                    ids.append(g.index.pids[a:b])
        if not ids:
            continue
        ids = np.unique(np.concatenate(ids))
        if no_motorway:
            ids = ids[~g.seg_mw[g.p_seg[ids]]]
            if len(ids) == 0:
                continue
        x1p, y1p, x2p, y2p = g.p_x1[ids], g.p_y1[ids], g.p_x2[ids], g.p_y2[ids]
        dx, dy = x2p - x1p, y2p - y1p
        L = np.hypot(dx, dy)
        ok = L > 0
        l2 = np.where(ok, L * L, 1.0)
        ux, uy = np.where(ok, dx / np.where(ok, L, 1.0), 0.0), np.where(ok, dy / np.where(ok, L, 1.0), 0.0)
        qx, qy = px[sel, None], py[sel, None]
        t = np.clip(((qx - x1p) * dx + (qy - y1p) * dy) / l2, 0, 1)
        d = np.hypot(qx - (x1p + t * dx), qy - (y1p + t * dy))
        cosang = tx[sel, None] * ux + ty[sel, None] * uy
        d = np.where((np.abs(cosang) >= cos_lim) & ok, d, np.inf)
        j = np.argmin(d, axis=1)
        best = d[np.arange(len(j)), j]
        for k in np.nonzero(best <= maxd)[0]:
            pid = ids[j[k]]
            sg = int(g.p_seg[pid])
            h = hits.get(sg, (0, 0))
            hits[sg] = (h[0] + 1, h[1] + (1 if cosang[k, j[k]] > 0 else -1))
            matched += 1
    return hits, len(px), matched


def accept_segments(g, hits, step=5.0):
    """当たった点が区間の長さの半分（最大 20 m）以上をおおう区間だけを採る。"""
    out = {}
    for s, (n, sgn) in hits.items():
        need = min(0.5 * g.seg_len[s], 20.0)
        if n * step >= need and n >= 1:
            out[s] = 1 if sgn >= 0 else -1
    return out


# ---- 照合の本体 -------------------------------------------------------------

def seg_coords(g, s, sign=1):
    xs = g.sx[g.seg_first[s]:g.seg_last[s] + 1]
    ys = g.sy[g.seg_first[s]:g.seg_last[s] + 1]
    if sign < 0:
        xs, ys = xs[::-1], ys[::-1]
    lon, lat = g.proj.lonlat(xs, ys)
    return lon, lat


def build(rows, g, log=lambda *a: print(*a, flush=True)):
    """JARTIC の行を照合し、警告用の地物の一覧と集計を返す。"""
    stats = Counter()
    rules = []
    rule_ix = {}

    def rule_id(rule):
        k = json.dumps(rule, sort_keys=True, ensure_ascii=False)
        if k not in rule_ix:
            rule_ix[k] = len(rules)
            rules.append(rule)
        return rule_ix[k]

    stops, signals, komawari, twostep_sign = [], [], [], []
    shinpou = []                      # 進行方向別通行区分: (区間の一覧, 線の始めの x, y, 終わりの x, y)
    speed_seg = {}                    # 区間 → (制限速度, 条件)
    oneway_feats, closure_feats = [], []
    lanes_seg = defaultdict(list)     # 区間 → [帯数]
    issues = Counter()
    line_cov = defaultdict(list)      # 種別 → 照合できた点の割合

    t0 = time.time()
    for i, r in enumerate(rows):
        if i and i % 20000 == 0:
            log('  %d 行（%.0f 秒）' % (i, time.time() - t0))
        kind = r[COL['kind']]
        stats['読んだ:' + KINDS[kind]] += 1
        lines = parse_coords(r[COL['coords']])
        if not lines:
            stats['座標なし:' + KINDS[kind]] += 1
            continue
        rule = make_rule(r)
        for q in rule.get('q', []):
            issues[KINDS[kind] + ':' + q] += 1
        if r[COL['shape']] == '1' or kind in ('63', '98', '56', '55'):
            lon, lat = lines[0][0]
            x, y = g.proj.xy(lon, lat)
            if kind == '63':
                stops.append((float(x), float(y), r[COL['key']]))
            elif kind == '98':
                signals.append((float(x), float(y)))
            elif kind == '56':
                komawari.append((float(x), float(y)))
            elif kind == '55':
                twostep_sign.append((float(x), float(y), rule_id(rule)))
            continue
        for pts in lines:
            if len(pts) < 2:
                stats['点 1 個の線:' + KINDS[kind]] += 1
                if kind == '58' and pts:
                    # 進行方向別通行区分の点 1 個の行（愛知で約 3 分の 1）: いちばん近い区間（15 m 以内）に置き、
                    # 交差点は lane_info で点から 30 m 以内の、その区間の端の節点に決める
                    x, y = g.proj.xy(pts[0][0], pts[0][1])
                    m = match_point(g, float(x), float(y), 15.0)
                    if m:
                        shinpou.append(({m['seg']: 1}, float(x), float(y), float(x), float(y)))
                continue
            lon = np.array([p[0] for p in pts])
            lat = np.array([p[1] for p in pts])
            xs, ys = g.proj.xy(lon, lat)
            # 一方通行・通行止めは一般道の規制なので高速には当てない（高架の下の道と取り違えない）
            hits, n, m = match_line(g, xs, ys, no_motorway=kind in LINE_NO_MOTORWAY)
            line_cov[KINDS[kind]].append(m / n if n else 0.0)
            segs = accept_segments(g, hits)
            stats['照合した区間:' + KINDS[kind]] += len(segs)
            stats['高速の区間に当たった:' + KINDS[kind]] += int(g.seg_mw[list(segs)].sum()) if segs else 0
            if not segs:
                stats['照合できない線:' + KINDS[kind]] += 1
                continue
            if kind == '112':
                v = _num(r[COL['speed']])
                if not v:
                    stats['速度なし'] += 1
                    continue
                if v <= SPEED_SURFACE_MAX and any(g.seg_mw[s] and g.seg_cls[s] not in LINK_CLS for s in segs):
                    # 低い制限速度が高速に当たったとき、高速を除いて当て直して一般道によく重なるなら一般道の規制とみる
                    # （名古屋高速 2 号東山線の下の 50 キロの線などが高架に当たり、高速の上で一般道の速度を出していた）
                    hits2, n2, m2 = match_line(g, xs, ys, no_motorway=True)
                    if n2 and m2 / n2 >= SURFACE_COVER:
                        segs2 = accept_segments(g, hits2)
                        if segs2:
                            stats['最高速度:高速から一般道へ移した線'] += 1
                            segs = segs2
                stats['最高速度:高速の区間（移した後）'] += int(sum(1 for s in segs if g.seg_mw[s]))
                rid = rule_id(rule)
                for s in segs:
                    old = speed_seg.get(s)
                    if old is None or v < old[0]:
                        speed_seg[s] = (v, rid)
            elif kind == '11':
                # 座標の順: 指定・禁止方向の別コード 1=禁止の向きの順（進入禁止地点から） 2=通れる向きの順
                forbid_along = r[COL['dir_code']].strip() != '2'
                rid = rule_id(rule)
                for s, sign in segs.items():
                    oneway_feats.append((s, sign if forbid_along else -sign, rid))
            elif kind == '5':
                rid = rule_id(rule)
                for s in segs:
                    closure_feats.append((s, rid, r[COL['name']].strip()))
            elif kind == '58':
                shinpou.append((segs, float(xs[0]), float(ys[0]), float(xs[-1]), float(ys[-1])))
            elif kind == '20':
                v = _num(r[COL['lanes']].translate(ZEN))
                if v:
                    for s in segs:
                        lanes_seg[s].append(v)

    # 一時停止: 近い区間に合わせ、近い方の端（交差点）へ向かう向きを止まる向きとする
    stop_out = []
    for x, y, key in stops:
        m = match_point(g, x, y, 20.0)
        if m is None:
            stats['一時停止:照合できない'] += 1
            continue
        s = m['seg']
        L = g.seg_len[s]
        to_v = m['off'] >= L / 2
        node = g.seg_v[s] if to_v else g.seg_u[s]
        dist_node = (L - m['off']) if to_v else m['off']
        dx, dy = (m['dx'], m['dy']) if to_v else (-m['dx'], -m['dy'])
        allowed = g.seg_dirs[s] & (1 if to_v else 2)
        if not allowed:
            stats['一時停止:止まる向きが一方通行の逆'] += 1
        if g.degree[node] < 3:
            stats['一時停止:近い端が交差点でない'] += 1
        stats['一時停止:照合した'] += 1
        stats['一時停止:交差点まで 0-5m' if dist_node < 5 else
              '一時停止:交差点まで 5-15m' if dist_node < 15 else
              '一時停止:交差点まで 15-30m' if dist_node < 30 else '一時停止:交差点まで 30m 以上'] += 1
        lon, lat = g.proj.lonlat(m['x'], m['y'])
        stop_out.append((float(lon), float(lat), float(bearing(dx, dy)), int(node), float(dist_node)))

    # 信号のある交差点の節点
    signal_nodes = set()
    for x, y in signals:
        n = nearest_node(g, x, y, 30.0, min_degree=3)
        if n is None:
            stats['信号機:交差点に合わない'] += 1
        else:
            signal_nodes.add(n)
    komawari_nodes = set()
    for x, y in komawari:
        n = nearest_node(g, x, y, 40.0, min_degree=3)
        if n is not None:
            komawari_nodes.add(n)
        else:
            stats['小回り:交差点に合わない'] += 1
    stats['信号のある交差点'] = len(signal_nodes)
    stats['小回りの交差点'] = len(komawari_nodes)

    return {'stats': stats, 'issues': issues, 'rules': rules, 'stops': stop_out,
            'speed_seg': speed_seg, 'oneway': oneway_feats, 'closures': closure_feats,
            'lanes_seg': dict(lanes_seg), 'signal_nodes': signal_nodes, 'komawari_nodes': komawari_nodes,
            'twostep_sign': twostep_sign, 'line_cov': line_cov, 'shinpou': shinpou}


def nearest_node(g, x, y, maxd, min_degree=1):
    ids = g.index.query(x, y, maxd)
    if len(ids) == 0:
        return None
    segs = np.unique(g.p_seg[ids])
    cand = np.unique(np.concatenate([g.seg_u[segs], g.seg_v[segs]]))
    cand = cand[(cand >= 0) & (g.degree[cand] >= min_degree)]
    if len(cand) == 0:
        return None
    d = np.hypot(g.nx[cand] - x, g.ny[cand] - y)
    j = int(np.argmin(d))
    return int(cand[j]) if d[j] <= maxd else None


def approach(g, s, node):
    """区間 s を通って節点 node へ向かうときの、節点の手前の向き（方位）。通れなければ None。"""
    if g.seg_v[s] == node and g.seg_dirs[s] & 1:
        i = g.seg_last[s]
        return float(bearing(g.sx[i] - g.sx[i - 1], g.sy[i] - g.sy[i - 1]))
    if g.seg_u[s] == node and g.seg_dirs[s] & 2:
        i = g.seg_first[s]
        return float(bearing(g.sx[i] - g.sx[i + 1], g.sy[i] - g.sy[i + 1]))
    return None


def incident(g):
    """節点 → つながる区間の一覧。"""
    inc = defaultdict(list)
    for s in range(len(g.seg_u)):
        u, v = int(g.seg_u[s]), int(g.seg_v[s])
        if u < 0 or u == v:
            continue
        inc[u].append(s)
        inc[v].append(s)
    return inc


def two_step(res, g):
    """原付一種が二段階右折になる交差点と、その入り方の向き（道路交通法 34 条 5 項）。
    信号のある交差点で、入る道の左側部分（一方通行は道路全体）の車両通行帯が 3 以上。小回りの交差点は除く。
    JARTIC の帯数が片側の数か両方向の合計かは、説明書の「片側・両側コード」が全件空で決められず、
    OSM の lanes との突き合わせでも両方の読み方に合う例が多い（docs/設計.md 段階 2）。そこで
      確か: 一方通行の道で 3 以上、または両方向の道で 6 以上（どちらの読み方でも片側 3 以上）
      かも: 両方向の道で 3〜5（片側の数と読んだときだけ 3 以上）
    に分ける。標識（55）の交差点は全部の入り方を「確か」にする。
    戻り値: 節点 → (確かな入り方の向き, かもしれない入り方の向き)"""
    inc = incident(g)
    # 法律上の一方通行は JARTIC の一方通行に合った区間だけ。OSM の一方通行（中央分離帯で上下を別の道に描いた大通りなど）は
    # 両方向の道の片側として数える
    legal_oneway = {sg for sg, _, rid in res['oneway'] if res['rules'][rid]['m'] & MOPED}
    out = {}
    for n in res['signal_nodes']:
        if n in res['komawari_nodes']:
            continue
        sure, maybe = [], []
        for s in inc.get(n, []):
            b = approach(g, s, n)
            if b is None:
                continue
            lanes = max(res['lanes_seg'].get(s, [0]))
            if s in legal_oneway:
                if lanes >= 3:
                    sure.append(round(b))
            elif lanes >= 6:
                sure.append(round(b))
            elif lanes >= 3:
                maybe.append(round(b))
        if sure or maybe:
            out[n] = (sure, maybe)
    for x, y, _ in res['twostep_sign']:
        n = nearest_node(g, x, y, 40.0, 3)
        if n is not None:
            out[n] = ([round(b) for b in (approach(g, s, n) for s in inc.get(n, [])) if b is not None], [])
    return out


LANE_MULTI = 1     # その入り方は片側 2 車線以上が確か
LANE_SHINPOU = 2   # その入り方の交差点の手前に進行方向別通行区分（路面の矢印で分けた車線）がある


def lane_info(res, g):
    """交差点への入り方ごとの車線の印（案内の「右の車線へ」に使う。道路交通法 34 条 1・2・4 項、35 条 1 項）。
    片側 2 車線以上が確か: 法律上の一方通行の道で帯数 2 以上、両方向の道で 4 以上（帯数が片側の数か両側の合計か
    決められないため、どちらの読み方でも片側 2 以上になるものだけ。two_step と同じ考え方）。
    進行方向別通行区分（58）は 10〜70 m の線で、交差点に近い方の端（30 m 以内の 3 本以上の道が集まる節点）を
    その区分の交差点とし、線に合った区間のうちその節点につながるものの入り方に印を付ける。
    戻り値: (節点 → {入り方の向き(整数): 印}, 集計)"""
    stats = Counter()
    legal_oneway = {sg for sg, _, rid in res['oneway'] if res['rules'][rid]['m'] & MOPED}
    out = defaultdict(dict)

    def mark(n, s, flag):
        b = approach(g, s, n)
        if b is None:
            return False
        k = int(round(b)) % 360
        out[n][k] = out[n].get(k, 0) | flag
        return True

    for s, v in res['lanes_seg'].items():
        lanes = max(v)
        if lanes >= 4 or (s in legal_oneway and lanes >= 2):
            for n in (int(g.seg_u[s]), int(g.seg_v[s])):
                if n >= 0 and g.degree[n] >= 3 and mark(n, s, LANE_MULTI):
                    stats['片側 2 車線以上の入り方'] += 1
    for segs, x0, y0, x1, y1 in res.get('shinpou', []):
        best = None
        for x, y in ((x0, y0), (x1, y1)):
            n = nearest_node(g, x, y, 30.0, 3)
            if n is None:
                continue
            d = math.hypot(float(g.nx[n]) - x, float(g.ny[n]) - y)
            if best is None or d < best[1]:
                best = (n, d)
        if best is None:
            stats['進行方向別:交差点に合わない'] += 1
            continue
        n = best[0]
        hit = False
        for s in segs:
            if n in (int(g.seg_u[s]), int(g.seg_v[s])):
                hit = mark(n, s, LANE_SHINPOU) or hit
        stats['進行方向別:入り方に合った' if hit else '進行方向別:入り方に合わない'] += 1
    return out, stats


def write_outputs(res, g, out_dir, cell, source):
    """画面用の升のファイル（c/ix_iy.json）・目録（manifest.json）・区間の属性（segments.json）を書く。"""
    os.makedirs(os.path.join(out_dir, 'c'), exist_ok=True)
    rules = res['rules']
    useful = [r['m'] != 0 for r in rules]
    cells = defaultdict(lambda: {'stop': [], 'spd': [], 'ow': [], 'cl': [], 'ts': []})
    counts = Counter()

    def cell_of(lon, lat):
        return '%d_%d' % (math.floor(lon / cell), math.floor(lat / cell))

    def flat(lon, lat):
        out = []
        for a, b in zip(lon, lat):
            out.append(round(float(a), 5))
            out.append(round(float(b), 5))
        return out

    def mid(lon, lat):
        k = len(lon) // 2
        return float(lon[k]), float(lat[k])

    for lon, lat, brg, node, dist in res['stops']:
        cells[cell_of(lon, lat)]['stop'].append([round(lon, 5), round(lat, 5), round(brg)])
        counts['一時停止'] += 1
    for sg, (v, rid) in res['speed_seg'].items():
        if not useful[rid]:
            continue
        lon, lat = seg_coords(g, sg)
        # 4 つ目は高速の線か（アプリは今の道が高速かで使う線を分ける。高架の上下で取り違えない）
        cells[cell_of(*mid(lon, lat))]['spd'].append([v, rid, flat(lon, lat), 1 if g.seg_mw[sg] else 0])
        counts['最高速度の区間'] += 1
    for sg, sign, rid in res['oneway']:
        if not useful[rid]:
            continue
        lon, lat = seg_coords(g, sg, sign)
        cells[cell_of(*mid(lon, lat))]['ow'].append([rid, flat(lon, lat)])
        counts['一方通行の区間'] += 1
    for sg, rid, name in res['closures']:
        if not useful[rid]:
            continue
        lon, lat = seg_coords(g, sg)
        cells[cell_of(*mid(lon, lat))]['cl'].append([rid, name, flat(lon, lat)])
        counts['通行止めの区間'] += 1
    ts = two_step(res, g)
    ts_nodes = []   # 経路探索の重み用（節点の番号つき。画面は座標でも番号が合うか確かめる）
    for n, (sure, maybe) in sorted(ts.items()):
        lon, lat = g.proj.lonlat(g.nx[n], g.ny[n])
        cells[cell_of(float(lon), float(lat))]['ts'].append([round(float(lon), 5), round(float(lat), 5), sure, maybe])
        ts_nodes.append([int(n), round(float(lon), 6), round(float(lat), 6), sure, maybe])
        counts['二段階右折の交差点（確か）' if sure else '二段階右折の交差点（かも）'] += 1
    files = {}
    total = 0
    for key, feats in sorted(cells.items()):
        name = 'c/%s.json' % key
        data = json.dumps(feats, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        with open(os.path.join(out_dir, name), 'wb') as f:
            f.write(data)
        files[key] = {'file': name, 'bytes': len(data), 'n': {k: len(v) for k, v in feats.items() if v}}
        total += len(data)
    manifest = {'version': 1, 'cell': cell, 'source': source,
                'rules': rules, 'cells': files, 'counts': dict(counts), 'bytes': total}
    with open(os.path.join(out_dir, 'manifest.json'), 'w', encoding='utf-8') as f:
        json.dump(manifest, f, ensure_ascii=False, separators=(',', ':'))
    seg = {'source': source, 'rules': rules,
           'speed': [[int(sg), v, rid] for sg, (v, rid) in sorted(res['speed_seg'].items())],
           'oneway': [[int(sg), sign, rid] for sg, sign, rid in res['oneway']],
           'closure': [[int(sg), rid] for sg, rid, _ in res['closures']],
           'lanes': [[int(sg), max(v)] for sg, v in sorted(res['lanes_seg'].items())]}
    with open(os.path.join(out_dir, 'segments.json'), 'w', encoding='utf-8') as f:
        json.dump(seg, f, ensure_ascii=False, separators=(',', ':'))
    # 二段階右折の交差点: [節点の番号, 経度, 緯度, 確かな入り方の向き, かもしれない入り方の向き]
    with open(os.path.join(out_dir, 'twostep.json'), 'w', encoding='utf-8') as f:
        json.dump({'source': source, 'nodes': ts_nodes}, f, ensure_ascii=False, separators=(',', ':'))
    # 交差点への入り方ごとの車線の印: [節点の番号, 経度, 緯度, [[入り方の向き, 印], …]]（印は LANE_MULTI・LANE_SHINPOU の和）
    lanes, lstats = lane_info(res, g)
    lane_nodes = []
    for n, by in sorted(lanes.items()):
        lon, lat = g.proj.lonlat(g.nx[n], g.ny[n])
        lane_nodes.append([int(n), round(float(lon), 6), round(float(lat), 6), [[b, f] for b, f in sorted(by.items())]])
    with open(os.path.join(out_dir, 'lanes.json'), 'w', encoding='utf-8') as f:
        json.dump({'source': source, 'nodes': lane_nodes}, f, ensure_ascii=False, separators=(',', ':'))
    for k, v in sorted(lstats.items()):
        print('  車線の印 %s: %d' % (k, v))
    return manifest


def main(argv=None):
    ap = argparse.ArgumentParser(description='JARTIC の交通規制を道路網に照合する')
    ap.add_argument('zip')
    ap.add_argument('graph_dir')
    ap.add_argument('out')
    ap.add_argument('--cell', type=float, default=0.1)
    args = ap.parse_args(argv)
    t0 = time.time()
    core = load_graph_part(args.graph_dir, 'core')
    shape = load_graph_part(args.graph_dir, 'shape')
    lon0 = float(np.median(core['node_lon'])) / 1e7
    lat0 = float(np.median(core['node_lat'])) / 1e7
    g = Graph(core, shape, Proj(lon0, lat0))
    print('道路網: 区間 %d・小片 %d（%.1f 秒）' % (len(g.seg_len), len(g.p_seg), time.time() - t0), flush=True)
    t1 = time.time()
    res = build(iter_rows(args.zip), g)
    print('照合 %.1f 秒' % (time.time() - t1))
    for k, v in sorted(res['stats'].items()):
        print('  %s: %d' % (k, v))
    for k, v in sorted(res['issues'].items()):
        print('  条件の注意 %s: %d' % (k, v))
    for k, v in res['line_cov'].items():
        a = np.array(v)
        print('  線の照合の割合 %s: 中央 %.2f・0.5 未満 %d / %d' % (k, float(np.median(a)), int((a < 0.5).sum()), len(a)))
    graph_meta = json.load(open(os.path.join(args.graph_dir, 'graph.json'), encoding='utf-8'))
    source = {'jartic': os.path.basename(args.zip), 'graph_core_sha256': graph_meta['files']['core']['sha256_gz']}
    m = write_outputs(res, g, args.out, args.cell, source)
    print('書き出し: 升 %d 個・%.1f MB・%s' % (len(m['cells']), m['bytes'] / 1e6,
                                         '・'.join('%s %d' % kv for kv in m['counts'].items())))
    return 0


if __name__ == '__main__':
    sys.exit(main())
