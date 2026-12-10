# -*- coding: utf-8 -*-
"""住所の索引（pipeline/build_address.py）の試験。作り物の小さな zip で確かめる。
実行方法: .venv/bin/python -m unittest tests.test_address -v（リポジトリの最上位で）"""
import json
import os
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pipeline'))
import build_address as A  # noqa: E402

GAIKU_HEAD = '"都道府県名","市区町村名","大字・丁目名","小字・通称名","街区符号・地番","座標系番号","Ｘ座標","Ｙ座標","緯度","経度","住居表示フラグ","代表フラグ","更新前履歴フラグ","更新後履歴フラグ"'
OAZA_HEAD = '"都道府県コード","都道府県名","市区町村コード","市区町村名","大字町丁目コード","大字町丁目名","緯度","経度","原典資料コード","大字・字・丁目区分コード"'


def gaiku(city, town, koaza, num, lat, lon, rep='1'):
    return f'"愛知県","{city}","{town}","{koaza}","{num}","7","0","0","{lat}","{lon}","1","{rep}","0","0"'


def load(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def make_zip(path, inner, lines):
    with zipfile.ZipFile(path, 'w') as z:
        z.writestr(inner, ('\r\n'.join(lines) + '\r\n').encode('cp932'))


class AddressTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = self.tmp.name
        self.g = os.path.join(d, 'g.zip')
        self.o = os.path.join(d, 'o.zip')
        make_zip(self.g, '23_2025.csv', [
            GAIKU_HEAD,
            gaiku('名古屋市中区', '栄三丁目', '', '10', '35.16000', '136.90000'),
            gaiku('名古屋市中区', '栄三丁目', '', '2', '35.16100', '136.90100'),
            gaiku('名古屋市中区', '栄三丁目', '', '2', '35.16200', '136.90200', rep='0'),   # 代表でない重複
            gaiku('豊田市', '三箇町', '中畑', '35第4', '35.05000', '137.15000'),
            gaiku('豊田市', '新町', '', '1', '35.06000', '137.16000'),   # 大字データに無い町字
        ])
        make_zip(self.o, '23000-19.0b/23_2025.csv', [
            OAZA_HEAD,
            '"23","愛知県","23106","名古屋市中区","231060001003","栄三丁目","35.16050","136.90050","0","3"',
            '"23","愛知県","23211","豊田市","232110001000","三箇町","35.05500","137.15500","0","1"',
        ])
        self.out = os.path.join(d, 'out')

    def tearDown(self):
        self.tmp.cleanup()

    def test_build_and_write(self):
        cities, towns, per = A.build(self.g, self.o)
        A.write(self.out, 'v', cities, towns, per)
        t = load(os.path.join(self.out, 'towns.json'))
        self.assertIn('位置参照情報', t['source'])
        names = {c[1]: c for c in t['cities']}
        self.assertEqual(names['名古屋市中区'][0], '23106')
        self.assertEqual(names['名古屋市中区'][4], 2)        # 代表でない行は数えない
        self.assertEqual(names['豊田市'][4], 2)
        tn = {(t['cities'][i][1], n): (x, y) for i, n, x, y in t['towns']}
        self.assertEqual(tn[('名古屋市中区', '栄三丁目')], (13690050, 3516050))   # 大字データの代表点
        self.assertIn(('豊田市', '三箇町 中畑'), tn)                              # 小字は空白で足す
        self.assertEqual(tn[('豊田市', '新町')], (13716000, 3506000))            # 大字データに無い町字は街区の平均
        nk = load(os.path.join(self.out, 'c', '23106.json'))
        self.assertEqual(nk['t']['栄三丁目'], [['2', 13690100, 3516100], ['10', 13690000, 3516000]])   # 数の順・代表の行
        ty = load(os.path.join(self.out, 'c', '23211.json'))
        self.assertEqual(ty['t']['三箇町 中畑'][0][0], '35第4')

    def test_num_key(self):
        self.assertEqual(sorted(['10', '2', '3-2', '3', '35第4'], key=A.num_key), ['2', '3', '3-2', '10', '35第4'])

    def test_bad_zip(self):
        bad = os.path.join(self.tmp.name, 'bad.zip')
        with zipfile.ZipFile(bad, 'w') as z:
            z.writestr('a.txt', 'x')
        with self.assertRaises(ValueError):
            list(A.read_csv(bad))


if __name__ == '__main__':
    unittest.main()
