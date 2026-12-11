# -*- coding: utf-8 -*-
"""build_graph の試験（小さな OSM を作って道路網にし、読み戻して確かめる）。

実行方法: .venv/bin/python -m unittest tests.test_graph -v
"""
import gzip
import hashlib
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'pipeline'))
import build_graph as bg  # noqa: E402
import graph_format as gf  # noqa: E402

# 点（緯度, 経度）。90・91 だけ範囲の外
NODES = {
    1: (35.000, 137.000), 2: (35.001, 137.000), 3: (35.002, 137.000), 4: (35.003, 137.000),
    5: (35.001, 136.999), 6: (35.001, 137.001),
    7: (35.010, 137.010), 8: (35.011, 137.010), 9: (35.012, 137.010), 10: (35.013, 137.010),
    11: (35.020, 137.020), 12: (35.021, 137.020),
    13: (35.030, 137.030), 14: (35.031, 137.030),
    15: (35.0135, 137.010), 16: (35.014, 137.010),
    90: (36.500, 138.500), 91: (36.501, 138.500),
    92: (35.040, 137.040),
}
# 点の印（高速・有料道路の案内: インター・料金所）。92 はどの道にも無いインター（道路網の節点にならない）
NODE_TAGS = {
    7: {'highway': 'motorway_junction', 'name': 'テストIC', 'ref': '5'},
    15: {'barrier': 'toll_booth', 'name': 'テスト料金所'},
    92: {'highway': 'motorway_junction', 'name': '浮いたJCT'},
}
WAYS = [
    (101, [1, 2, 3, 4], {'highway': 'residential'}),                 # 2 と 3 で分かれる・両方向
    (102, [5, 2, 6], {'highway': 'primary', 'oneway': 'yes'}),       # 一方通行
    (103, [7, 8], {'highway': 'motorway', 'name': '東名高速道路', 'ref': 'E1', 'lanes': '3',
                   'turn:lanes': 'through|through|slight_right'}),  # 高速（一方通行の扱い）
    (104, [8, 9], {'highway': 'trunk', 'motorroad': 'yes', 'destination': '小牧;一宮', 'destination:ref': 'E41'}),  # 自動車専用道路
    (105, [9, 10], {'highway': 'residential', 'moped': 'no'}),       # 原付一種だけ不可
    (106, [11, 12], {'highway': 'service', 'service': 'parking_aisle'}),  # 入れない
    (107, [13, 14], {'highway': 'track'}),                           # 入れない
    (108, [90, 91], {'highway': 'residential'}),                     # 範囲の外
    (109, [3, 13], {'highway': 'residential', 'access': 'private', 'motorcycle': 'yes'}),
    (110, [10, 15, 16], {'highway': 'residential'}),                 # 途中に形の点（15）
]
# 曲がる向きの規制（id, 規制の印, [(役割, 種類, 番号)]）
RELS = [
    (1001, {'type': 'restriction', 'restriction': 'no_right_turn'}, [('from', 'way', 105), ('via', 'node', 10), ('to', 'way', 110)]),
    (1002, {'type': 'restriction', 'restriction': 'only_straight_on'}, [('from', 'way', 103), ('via', 'node', 8), ('to', 'way', 104)]),
    # 経由の節点 2 は way 101 の途中なので使わない
    (1003, {'type': 'restriction', 'restriction': 'no_left_turn'}, [('from', 'way', 101), ('via', 'node', 2), ('to', 'way', 102)]),
    # 二輪は除外
    (1004, {'type': 'restriction', 'restriction': 'no_u_turn', 'except': 'bicycle;motorcycle'}, [('from', 'way', 110), ('via', 'node', 10), ('to', 'way', 110)]),
    # 範囲の外の way
    (1005, {'type': 'restriction', 'restriction': 'no_left_turn'}, [('from', 'way', 108), ('via', 'node', 90), ('to', 'way', 108)]),
    (1006, {'type': 'restriction', 'restriction:motorcycle': 'no_u_turn'}, [('from', 'way', 110), ('via', 'node', 10), ('to', 'way', 110)]),
]


def write_osm(path):
    with open(path, 'w') as f:
        f.write("<?xml version='1.0' encoding='UTF-8'?>\n<osm version='0.6'>\n")
        for i, (lat, lon) in sorted(NODES.items()):
            tags = ''.join("<tag k='%s' v='%s'/>" % kv for kv in NODE_TAGS.get(i, {}).items())
            f.write("<node id='%d' version='1' lat='%.7f' lon='%.7f'>%s</node>\n" % (i, lat, lon, tags))
        for wid, nds, tags in WAYS:
            f.write("<way id='%d' version='1'>" % wid)
            for n in nds:
                f.write("<nd ref='%d'/>" % n)
            for k, v in tags.items():
                f.write("<tag k='%s' v='%s'/>" % (k, v))
            f.write('</way>\n')
        for rid, tags, members in RELS:
            f.write("<relation id='%d' version='1'>" % rid)
            for role, typ, ref in members:
                f.write("<member type='%s' ref='%d' role='%s'/>" % (typ, ref, role))
            for k, v in tags.items():
                f.write("<tag k='%s' v='%s'/>" % (k, v))
            f.write('</relation>\n')
        f.write('</osm>\n')


class GraphTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        osm = os.path.join(cls.dir, 'a.osm')
        write_osm(osm)
        out = os.path.join(cls.dir, 'out')
        # 切る大きさを約 500 バイトにして、必ず複数のファイルに分かれるようにする
        rc = bg.main([osm, out, '--bbox', '136.9,34.9,137.1,35.1', '--tmp', cls.dir, '--part-mib', '0.0005'])
        assert rc == 0
        with open(os.path.join(out, 'graph.json')) as f:
            cls.info = json.load(f)
        with open(os.path.join(out, 'turns.json')) as f:
            cls.turns = json.load(f)
        with open(os.path.join(out, 'motorway.json'), encoding='utf-8') as f:
            cls.mw = json.load(f)
        cls.g = {}
        for part in ('core', 'shape'):
            fi = cls.info['files'][part]
            buf = b''.join(open(os.path.join(out, n), 'rb').read() for n in fi['parts'])
            assert hashlib.sha256(buf).hexdigest() == fi['sha256_gz']
            raw = os.path.join(cls.dir, part + '.bin')
            with open(raw, 'wb') as fo:
                fo.write(gzip.decompress(buf))
            meta, arrays = gf.read_graph(raw)
            assert meta['part'] == part
            if part == 'core':
                cls.meta = meta
            cls.g.update(arrays)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir)

    def edges(self):
        """(始点の座標, 終点の座標) → (長さ m, 印)"""
        g = self.g
        out = {}
        for u in range(len(g['node_lon'])):
            for k in range(g['csr_offset'][u], g['csr_offset'][u + 1]):
                v = g['edge_to'][k]
                a = (int(g['node_lat'][u]), int(g['node_lon'][u]))
                b = (int(g['node_lat'][v]), int(g['node_lon'][v]))
                out[(a, b)] = (g['edge_len_dm'][k] / 10, int(g['edge_flags'][k]))
        return out

    def p(self, nid):
        lat, lon = NODES[nid]
        return (int(round(lat * 1e7)), int(round(lon * 1e7)))

    def test_counts(self):
        # 節点: 1,2,3,4,5,6,7,8,9,10,13,16 = 12
        # 区間: 1-2,2-3,3-4 / 5-2,2-6 / 7-8 / 8-9 / 9-10 / 3-13 / 10-16 = 10
        # 有向: 101 が 6、102 が 2、103 が 1、104・105・109・110 が 2 ずつ = 17
        self.assertEqual(self.meta['nodes'], 12)
        self.assertEqual(self.meta['segments'], 10)
        self.assertEqual(self.meta['edges'], 17)

    def test_length_and_shape(self):
        e = self.edges()
        length, _ = e[(self.p(10), self.p(16))]
        # 10→15→16 は緯度 0.001 度 ≒ 111.2 m
        self.assertAlmostEqual(length, 111.2, delta=0.3)
        self.assertIn((self.p(16), self.p(10)), e)
        g = self.g
        lens = (g['seg_last'].astype(int) - g['seg_first'].astype(int)).tolist()
        self.assertEqual(sorted(lens).count(2), 1, '形の点を挟む区間は 10-16 の 1 本だけ')

    def test_oneway(self):
        e = self.edges()
        self.assertIn((self.p(5), self.p(2)), e)
        self.assertNotIn((self.p(2), self.p(5)), e)
        self.assertIn((self.p(7), self.p(8)), e)
        self.assertNotIn((self.p(8), self.p(7)), e)

    def test_access(self):
        e = self.edges()
        _, f = e[(self.p(7), self.p(8))]
        self.assertEqual(f & 7, gf.F_MOTO)
        self.assertTrue(f & gf.F_MOTORWAY)
        _, f = e[(self.p(8), self.p(9))]
        self.assertEqual(f & 7, gf.F_MOTO)
        _, f = e[(self.p(9), self.p(10))]
        self.assertEqual(f & 7, gf.F_SMALL | gf.F_MOTO)
        _, f = e[(self.p(3), self.p(13))]
        self.assertEqual(f & 7, gf.F_SMALL | gf.F_MOTO)
        _, f = e[(self.p(2), self.p(1))]
        self.assertTrue(f & gf.F_REVERSED)
        self.assertEqual((f >> gf.CLASS_SHIFT) & 15, gf.HIGHWAY_CLASS['residential'])

    def test_parts(self):
        for part in ('core', 'shape'):
            self.assertGreater(len(self.info['files'][part]['parts']), 1, part)

    def test_access_bits_restricted(self):
        # 高速道路で access=no でも motorcycle=yes なら 126cc 以上だけ（原付二種は不可）
        self.assertEqual(bg.access_bits({'access': 'no', 'motorcycle': 'yes'}, 'motorway'), gf.F_MOTO)
        self.assertEqual(bg.access_bits({'motorroad': 'yes', 'moped': 'yes'}, 'trunk'), gf.F_MOTO)
        self.assertEqual(bg.access_bits({'motorcycle': 'no'}, 'primary'), gf.F_MOPED)
        self.assertEqual(bg.access_bits({'service': 'driveway'}, 'service'), 0)

    def node_of(self, nid):
        lat, lon = self.p(nid)
        g = self.g
        return [i for i in range(len(g['node_lon'])) if g['node_lat'][i] == lat and g['node_lon'][i] == lon][0]

    def seg_between(self, a, b):
        """節点 a・b を結ぶ区間の番号"""
        g = self.g
        u, v = self.node_of(a), self.node_of(b)
        for x in range(len(g['node_lon'])):
            for k in range(g['csr_offset'][x], g['csr_offset'][x + 1]):
                if {x, int(g['edge_to'][k])} == {u, v}:
                    return int(g['edge_seg'][k])
        raise AssertionError((a, b))

    def test_turns(self):
        self.assertEqual(self.turns['source']['graph_core_sha256'], self.info['files']['core']['sha256_gz'])
        want = sorted([
            [self.node_of(10), self.seg_between(9, 10), self.seg_between(10, 16), 0],   # 1001 右折禁止
            [self.node_of(8), self.seg_between(7, 8), self.seg_between(8, 9), 1],       # 1002 直進のみ
            [self.node_of(10), self.seg_between(10, 16), self.seg_between(10, 16), 0],  # 1006 二輪の U ターン禁止
        ])
        self.assertEqual(self.turns['turns'], want)
        st = self.info['turns']
        self.assertEqual(st['relations'], 5)  # 1004（二輪は除外）は読まない
        self.assertEqual((st['used'], st['not_end'], st['no_way']), (3, 1, 1))

    def test_motorway(self):
        mw = self.mw
        self.assertEqual(mw['source']['graph_core_sha256'], self.info['files']['core']['sha256_gz'])
        nm = mw['names']
        segs = {s: (nm[a] if a >= 0 else None, nm[b] if b >= 0 else None) for s, a, b, *_ in mw['segs']}
        # 高速の名前・自動車専用道路の方面（; は ・ に）。一般道（residential など）は入れない
        self.assertEqual(segs, {self.seg_between(7, 8): ('東名高速道路', None), self.seg_between(8, 9): (None, '小牧・一宮')})
        # 道路網の節点のインターだけ（道の無いインターは数だけ）
        self.assertEqual([[j[0], nm[j[1]], j[2]] for j in mw['junctions']], [[self.node_of(7), 'テストIC', '5']])
        # 案内板の値: 路線番号・車線数・車線ごとの行き先・行き先の路線番号（無ければ -1・0）
        opt = {r[0]: (nm[r[3]] if r[3] >= 0 else None, r[4], nm[r[5]] if r[5] >= 0 else None, nm[r[6]] if r[6] >= 0 else None)
               for r in mw['segs']}
        self.assertEqual(opt, {self.seg_between(7, 8): ('E1', 3, 'through|through|slight_right', None),
                               self.seg_between(8, 9): (None, 0, None, 'E41')})
        self.assertEqual([[t[0], t[1], nm[t[2]]] for t in mw['tolls']], [[13701000, 3501350, 'テスト料金所']])

    def test_excluded(self):
        lats = set(self.g['node_lat'].tolist())
        for nid in (11, 12, 14, 90, 91):
            self.assertNotIn(self.p(nid)[0], lats, nid)


if __name__ == '__main__':
    unittest.main()
