# -*- coding: utf-8 -*-
"""公開前の確かめ（pipeline/check_release.py）の試験。小さな偽のデータのフォルダで確かめる。
実行方法: .venv/bin/python -m unittest tests.test_check_release -v（リポジトリの最上位で）"""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pipeline'))
import check_release as C  # noqa: E402

SHA = 'a' * 64


def make(root, sha_turns=SHA, pois=2):
    files = {
        'tiles/manifest.json': {'version': 1},
        'graph/graph.json': {'nodes': 10, 'files': {'core': {'sha256_gz': SHA, 'parts': ['graph.bin.gz.000']},
                                                    'shape': {'sha256_gz': 'b' * 64, 'parts': ['shape.bin.gz.000']}}},
        'graph/turns.json': {'source': {'graph_core_sha256': sha_turns}, 'turns': [[1, 2, 3, 0]]},
        'graph/motorway.json': {'source': {'graph_core_sha256': SHA}, 'names': [], 'segs': [], 'junctions': [], 'tolls': []},
        'alerts/manifest.json': {},
        'alerts/segments.json': {'source': {'graph_core_sha256': SHA}},
        'alerts/twostep.json': {'source': {'graph_core_sha256': SHA}},
        'alerts/lanes.json': {'source': {'graph_core_sha256': SHA}, 'nodes': []},
        'alerts/jartic_source.json': {'targetMonth': '2026年10月'},
        'address/towns.json': {'towns': [1, 2]},
        'names/names.json': {'items': [1]},
        'pois/pois.json': {'items': [1] * pois},
        'pois/signals.json': {'signals': [1, 2]},
        'police/police.json': {'items': [1, 2]},
    }
    for rel, obj in files.items():
        os.makedirs(os.path.dirname(os.path.join(root, rel)), exist_ok=True)
        with open(os.path.join(root, rel), 'w') as f:
            json.dump(obj, f)
    for name in ('graph.bin.gz.000', 'shape.bin.gz.000'):
        with open(os.path.join(root, 'graph', name), 'wb') as f:
            f.write(b'x' * 1000)


class CheckReleaseTest(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp()

    def tearDown(self):
        shutil.rmtree(self.root)

    def test_ok(self):
        make(self.root)
        self.assertEqual(C.check(self.root), [])

    def test_fingerprint_mismatch(self):
        make(self.root, sha_turns='c' * 64)
        p = C.check(self.root)
        self.assertEqual(len(p), 1)
        self.assertIn('graph/turns.json', p[0])

    def test_missing_and_zero(self):
        make(self.root, pois=0)
        os.remove(os.path.join(self.root, 'graph', 'shape.bin.gz.000'))
        p = C.check(self.root)
        self.assertTrue(any('shape.bin.gz.000' in x for x in p), p)
        self.assertTrue(any('コンビニ・ガソリンスタンド が 0 件' in x for x in p), p)
        os.remove(os.path.join(self.root, 'pois', 'pois.json'))
        self.assertEqual(C.check(self.root), ['ファイルが無い: pois/pois.json'])

    def test_shrink(self):
        make(self.root)
        prev = {'files': [['graph/graph.bin.gz.000', 2000], ['names/names.json', 5]]}
        p = C.check(self.root, prev)
        self.assertEqual(len(p), 1)
        self.assertIn('graph/graph.bin.gz.000', p[0])
        self.assertEqual(C.check(self.root, {'files': [['graph/graph.bin.gz.000', 1100]]}), [])


if __name__ == '__main__':
    unittest.main()
