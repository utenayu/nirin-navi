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
}
WAYS = [
    (101, [1, 2, 3, 4], {'highway': 'residential'}),                 # 2 と 3 で分かれる・両方向
    (102, [5, 2, 6], {'highway': 'primary', 'oneway': 'yes'}),       # 一方通行
    (103, [7, 8], {'highway': 'motorway'}),                          # 高速（一方通行の扱い）
    (104, [8, 9], {'highway': 'trunk', 'motorroad': 'yes'}),         # 自動車専用道路
    (105, [9, 10], {'highway': 'residential', 'moped': 'no'}),       # 原付一種だけ不可
    (106, [11, 12], {'highway': 'service', 'service': 'parking_aisle'}),  # 入れない
    (107, [13, 14], {'highway': 'track'}),                           # 入れない
    (108, [90, 91], {'highway': 'residential'}),                     # 範囲の外
    (109, [3, 13], {'highway': 'residential', 'access': 'private', 'motorcycle': 'yes'}),
    (110, [10, 15, 16], {'highway': 'residential'}),                 # 途中に形の点（15）
]


def write_osm(path):
    with open(path, 'w') as f:
        f.write("<?xml version='1.0' encoding='UTF-8'?>\n<osm version='0.6'>\n")
        for i, (lat, lon) in sorted(NODES.items()):
            f.write("<node id='%d' version='1' lat='%.7f' lon='%.7f'/>\n" % (i, lat, lon))
        for wid, nds, tags in WAYS:
            f.write("<way id='%d' version='1'>" % wid)
            for n in nds:
                f.write("<nd ref='%d'/>" % n)
            for k, v in tags.items():
                f.write("<tag k='%s' v='%s'/>" % (k, v))
            f.write('</way>\n')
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

    def test_excluded(self):
        lats = set(self.g['node_lat'].tolist())
        for nid in (11, 12, 14, 90, 91):
            self.assertNotIn(self.p(nid)[0], lats, nid)


if __name__ == '__main__':
    unittest.main()
