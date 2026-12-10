# -*- coding: utf-8 -*-
"""名前の索引（pipeline/build_names.py）の種類の分け方と読みの試験。
実行方法: .venv/bin/python -m unittest tests.test_names -v（リポジトリの最上位で）"""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pipeline'))
import build_names as N  # noqa: E402


def kind(**tags):
    k = N.kind_of(tags)
    return None if k is None else N.KINDS[k]


class NamesTest(unittest.TestCase):
    def test_kinds(self):
        self.assertEqual(kind(railway='station', name='名古屋'), '駅')
        self.assertEqual(kind(public_transport='station', train='yes'), '駅')
        self.assertEqual(kind(public_transport='station', bus='yes'), '施設')      # バスターミナルは駅にしない
        self.assertEqual(kind(amenity='bus_station', public_transport='station'), '施設')
        self.assertEqual(kind(place='suburb'), '地名')
        self.assertEqual(kind(amenity='townhall'), '役所')
        self.assertEqual(kind(amenity='hospital'), '病院')
        self.assertEqual(kind(amenity='place_of_worship'), '観光')
        self.assertEqual(kind(leisure='park'), '公園')
        self.assertEqual(kind(shop='convenience'), '店')
        self.assertEqual(kind(amenity='restaurant'), '飲食')
        self.assertEqual(kind(amenity='fuel'), '給油')
        self.assertEqual(kind(amenity='motorcycle_parking'), '駐車場')
        self.assertEqual(kind(office='company'), '施設')
        self.assertIsNone(kind(highway='residential'))                              # 道は入れない
        self.assertIsNone(kind(building='yes'))

    def test_reading(self):
        self.assertEqual(N.reading({'name:ja-Hira': 'なごや'}), 'なごや')
        self.assertEqual(N.reading({'name:ja_kana': 'ナゴヤ'}), 'なごや')
        self.assertEqual(N.reading({}), '')


if __name__ == '__main__':
    unittest.main()
