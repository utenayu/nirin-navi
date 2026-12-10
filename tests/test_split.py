# -*- coding: utf-8 -*-
"""split_pmtiles の試験。

実行方法: .venv/bin/python -m unittest tests.test_split -v
（.venv は README の「手元の準備」で作る。Python 3.9 以上）
"""
import json
import os
import random
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), '..', 'pipeline'))
import split_pmtiles as sp  # noqa: E402
from pmtiles.reader import MmapSource, Reader  # noqa: E402
from pmtiles.tile import Compression, TileType, zxy_to_tileid  # noqa: E402
from pmtiles.writer import Writer  # noqa: E402


def make_source(path, tiles):
    header = {
        'tile_type': TileType.MVT, 'tile_compression': Compression.GZIP,
        'min_lon_e7': 1366700000, 'min_lat_e7': 345700000, 'max_lon_e7': 1378400000, 'max_lat_e7': 354300000,
        'center_zoom': 10, 'center_lon_e7': 1369000000, 'center_lat_e7': 351800000,
    }
    with open(path, 'wb') as f:
        w = Writer(f)
        for (z, x, y), b in sorted(tiles.items(), key=lambda kv: zxy_to_tileid(*kv[0])):
            w.write_tile(zxy_to_tileid(z, x, y), b)
        w.finalize(header, {'name': 'test'})


class SplitTest(unittest.TestCase):
    def setUp(self):
        rnd = random.Random(7)
        tiles = {}
        # z0..9 は 1 本道、z10..13 は z9 の (454, 201) の下を全部（340 枚）
        x, y = 454, 201
        for z in range(9, -1, -1):
            tiles[(z, x, y)] = bytes(rnd.getrandbits(8) for _ in range(300))
            x, y = x >> 1, y >> 1
        for z in range(10, 14):
            d = z - 9
            for xx in range(454 << d, (455 << d)):
                for yy in range(201 << d, (202 << d)):
                    n = 2000 if (xx + yy) % 5 == 0 else 400
                    tiles[(z, xx, yy)] = bytes(rnd.getrandbits(8) for _ in range(n))
        self.tiles = tiles
        self.dir = tempfile.TemporaryDirectory()
        self.src = os.path.join(self.dir.name, 'src.pmtiles')
        make_source(self.src, tiles)

    def tearDown(self):
        self.dir.cleanup()

    def test_all_tiles_readable_and_files_small(self):
        out = os.path.join(self.dir.name, 'out')
        limit_mib = 60000 / sp.MIB  # 60 KB を上限にして何段も分けさせる
        rc = sp.main([self.src, out, '--limit-mib', str(limit_mib), '--base-max', '9'])
        self.assertEqual(rc, 0)
        with open(os.path.join(out, 'manifest.json')) as f:
            m = json.load(f)
        self.assertGreater(len(m['split']), 1, '分けが起きていない')
        m['split_set'] = set(m['split'])
        readers = {}
        for (z, x, y), want in self.tiles.items():
            name = sp.lookup(m, z, x, y)
            self.assertIsNotNone(name, (z, x, y))
            if name not in readers:
                f = open(os.path.join(out, name), 'rb')
                self.addCleanup(f.close)
                readers[name] = Reader(MmapSource(f))
            self.assertEqual(readers[name].get(z, x, y), want, (z, x, y, name))
        for name in [m['base']] + [s['file'] for s in m['shards'].values()]:
            self.assertLessEqual(os.path.getsize(os.path.join(out, name)), 60000, name)
        # 範囲の外は None
        self.assertIsNone(sp.lookup(m, 12, 0, 0))

    def test_no_split_when_small(self):
        base, shards, split = sp.plan([(9, 1, 1, 10), (10, 2, 2, 10), (11, 4, 4, 10)], 9, 1000, 14)
        self.assertEqual(split, set())
        self.assertEqual(list(shards), ['10/2/2'])
        self.assertEqual(base, [(9, 1, 1)])


if __name__ == '__main__':
    unittest.main()
