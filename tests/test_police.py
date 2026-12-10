# -*- coding: utf-8 -*-
"""取締りの対象エリア（pipeline/build_police.py）の試験。表の読み方と、小さな OSM・住所の索引で組み立てた結果を確かめる。
実行方法: .venv/bin/python -m unittest tests.test_police -v（リポジトリの最上位で）"""
import csv
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pipeline'))
import build_police as P  # noqa: E402


class ParseTest(unittest.TestCase):
    def test_route_keys(self):
        self.assertEqual(P.route_keys('国道19号'), [('ref', '19')])
        self.assertEqual(P.route_keys('①国道23号'), [('ref', '23')])
        self.assertEqual(P.route_keys('国道23号（バイパスを含む）'), [('ref', '23')])
        self.assertEqual(P.route_keys('国道23号・西尾張中央道'), [('ref', '23'), ('name', '西尾張中央道')])
        self.assertEqual(P.route_keys('主要地方道名古屋津島線'), [('name', '名古屋津島線')])
        self.assertEqual(P.route_keys('県道鳥ケ地名古屋線（堤防道路）'), [('name', '鳥ケ地名古屋線')])
        self.assertEqual(P.route_keys('名古屋高速道路'), [('name', '名古屋高速')])
        for generic in ('市道', '名古屋市道', '小牧市道', '県道', '旭北学区', '松栄学区の通学路', 'その他名古屋市県道',
                        '大府北部（北山、共和西学区）', '市道（長久手西地区）'):
            self.assertEqual(P.route_keys(generic), [], generic)

    def test_town_pieces_and_time(self):
        self.assertEqual(P.town_pieces('内山3丁目地内'), ['内山三丁目'])
        self.assertEqual(P.town_pieces('白壁・出来町地内'), ['白壁', '出来町'])
        self.assertEqual(P.town_pieces('錦二丁目及び栄二丁目'), ['錦二丁目', '栄二丁目'])
        self.assertEqual(P.town_pieces('日進市内・東郷町内'), ['日進市', '東郷町'])
        self.assertEqual(P.town_pieces('神田町、共和町地内'), ['神田町', '共和町'])
        self.assertEqual(P.parse_time('7:00-9:00,13:00-20:00'), ([[700, 900], [1300, 2000]], False))
        self.assertEqual(P.parse_time('23:00-2:00'), ([[2300, 200]], False))
        self.assertEqual(P.parse_time('登下校時間帯'), (None, True))
        with self.assertRaises(ValueError):
            P.parse_time('朝')

    def test_nagoya_kousoku(self):
        # 線の名前で絞る（「名古屋高速」だけだと国道 41 号の上の楠線・小牧線まで拾う）
        self.assertEqual(P.nagoya_kousoku_keys('環状線・大高線'),
                         [('name', '名古屋高速都心環状線'), ('name', '名古屋高速環状線'), ('name', '名古屋高速3号')])
        keys = P.nagoya_kousoku_keys('環状線・大高線')
        self.assertEqual(P.way_matches({'highway': 'motorway', 'name': '名古屋高速1号楠線'}, keys), set())
        self.assertEqual(P.way_matches({'highway': 'motorway', 'name': '名古屋高速11号小牧線'}, keys), set())
        self.assertTrue(P.way_matches({'highway': 'motorway', 'name': '名古屋高速3号線大高線'}, keys))
        self.assertEqual(P.nagoya_kousoku_keys('全線'), [('name', '名古屋高速')])

    def test_simplify_closed_ring(self):
        # 始点と終点が同じ輪を 2 点につぶさない（つぶすと市の境界の判定が全部外れる）
        sq = [(137.0, 35.0), (137.1, 35.0), (137.1, 35.1), (137.0, 35.1), (137.0, 35.0)]
        self.assertEqual(P.simplify(sq, 30), sq)
        self.assertTrue(P.point_in_rings(137.05, 35.05, [P.simplify(sq, 30)]))

    def test_clip_cuts_long_segment(self):
        # 境界をまたぐ長い小片は、境界のあたりで切る（丸ごと残さない）
        sq = [[(137.0, 35.0), (137.1, 35.0), (137.1, 35.1), (137.0, 35.1), (137.0, 35.0)]]
        out = P.clip([[(136.9, 35.05), (137.2, 35.05)]], lambda x, y: P.point_in_rings(x, y, sq))
        self.assertEqual(len(out), 1)
        self.assertTrue(136.99 < out[0][0][0] < 137.0 and 137.1 < out[0][-1][0] < 137.101, (out[0][0], out[0][-1]))

    def test_way_matches(self):
        keys = [('ref', '19'), ('name', '東名高速道路'), ('name', '名古屋長久手線')]
        self.assertEqual(P.way_matches({'highway': 'trunk', 'ref': '19;41'}, keys), {0})
        self.assertEqual(P.way_matches({'highway': 'residential', 'ref': '19'}, keys), set(), '細い道の番号は国道としない')
        self.assertEqual(P.way_matches({'highway': 'motorway', 'name': '東名高速道路'}, keys), {1})
        self.assertEqual(P.way_matches({'highway': 'motorway', 'name': '新東名高速道路'}, keys), set(), '新東名は東名でない')
        self.assertEqual(P.way_matches({'highway': 'primary', 'name': '県道60号名古屋長久手線'}, keys), {2})


# 経度 137.0〜137.1・緯度 35.0〜35.1 の四角の市（行政界）、東西の国道 19 号、町の代表点
OSM = """<?xml version='1.0' encoding='UTF-8'?>
<osm version='0.6'>
<node id='1' version='1' lat='35.0000000' lon='137.0000000'/>
<node id='2' version='1' lat='35.0000000' lon='137.1000000'/>
<node id='3' version='1' lat='35.1000000' lon='137.1000000'/>
<node id='4' version='1' lat='35.1000000' lon='137.0000000'/>
<node id='10' version='1' lat='35.0500000' lon='136.9000000'/>
<node id='11' version='1' lat='35.0500000' lon='137.0500000'/>
<node id='12' version='1' lat='35.0500000' lon='137.2000000'/>
<way id='1' version='1'><nd ref='1'/><nd ref='2'/><nd ref='3'/><nd ref='4'/><nd ref='1'/></way>
<way id='20' version='1'><nd ref='10'/><nd ref='11'/><nd ref='12'/><tag k='highway' v='trunk'/><tag k='ref' v='19'/></way>
<relation id='100' version='1'><member type='way' ref='1' role='outer'/>
<tag k='type' v='boundary'/><tag k='boundary' v='administrative'/><tag k='admin_level' v='7'/><tag k='name' v='四角市'/></relation>
</osm>
"""
TOWNS = {'version': 't', 'source': 't',
         'cities': [['1', '四角市', 13705000, 3505000, 1], ['2', '遠い市', 13800000, 3600000, 1]],
         'towns': [[0, '甲町一丁目', 13705000, 3505000], [0, '甲町二丁目', 13706000, 3505000],
                   [1, '甲町', 13800000, 3600000], [0, '乙町中山', 13702000, 3508000]]}
SHISHIN = [
    ['01', '四角', '国道19号', '甲町地内', '60', '7:00-9:00', '自動'],
    ['01', '四角', '市道', '乙町地内', '30', '登下校時間帯', '目視'],
    ['01', '四角', '国道19号', '四角市内', '60', '7:00-9:00', '自動'],
]
KAHAN = [['2026-12-11', '四角市内', ''], ['2026-12-11', '四角市内', '国道19号']]


class BuildTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        cls.osm = os.path.join(cls.dir, 'a.osm')
        with open(cls.osm, 'w', encoding='utf-8') as f:
            f.write(OSM)
        cls.towns = os.path.join(cls.dir, 'towns.json')
        with open(cls.towns, 'w', encoding='utf-8') as f:
            json.dump(TOWNS, f, ensure_ascii=False)
        pol = os.path.join(cls.dir, 'police')
        os.makedirs(pol)
        with open(os.path.join(pol, '速度取締指針_T.csv'), 'w', encoding='utf-8', newline='') as f:
            w = csv.writer(f)
            w.writerow(['署番号', '警察署', '重点路線', '地域', '規制速度', '重点取締時間帯', '読み方'])
            w.writerows(SHISHIN)
        with open(os.path.join(pol, '可搬式_T.csv'), 'w', encoding='utf-8', newline='') as f:
            w = csv.writer(f)
            w.writerow(['実施予定日', '場所', '路線'])
            w.writerows(KAHAN)
        cls.saved = (P.POLICE_DIR, dict(P.STATION_CITY))
        P.POLICE_DIR = pol
        P.STATION_CITY['四角'] = ['四角市']
        cls.data, cls.stats = P.build(cls.osm, cls.towns, [136.8, 34.9, 137.3, 35.2], log=lambda *a: None)

    @classmethod
    def tearDownClass(cls):
        P.POLICE_DIR, sc = cls.saved
        P.STATION_CITY.clear()
        P.STATION_CITY.update(sc)
        shutil.rmtree(cls.dir)

    def test_area(self):
        self.assertEqual([a['name'] for a in self.data['areas']], ['四角市'])
        self.assertEqual(len(self.data['areas'][0]['rings']), 1)

    def test_items(self):
        it = self.data['items']
        self.assertEqual(len(it), 5)
        # 町の行: 四角市の甲町（一・二丁目）を選び（遠い市の甲町でなく）、その円の中の国道 19 号だけ
        town = it[0]
        self.assertIn('lines', town)
        xs = [v for line in town['lines'] for v in line[0::2]]
        self.assertTrue(13700000 < min(xs) and max(xs) < 13712000, (min(xs), max(xs)))
        # 路線の無い町の行（乙町中山）は町の円
        self.assertEqual(it[1]['school'], True)
        self.assertIn('zone', it[1])
        self.assertEqual(it[1]['zone'][:2], [13702000, 3508000])
        # 市の行: 市の境界の中の国道 19 号（経度 137.0〜137.1）
        xs = [v for line in it[2]['lines'] for v in line[0::2]]
        self.assertTrue(13699000 <= min(xs) and max(xs) <= 13711000, (min(xs), max(xs)))
        # 可搬式: 路線が無ければ市の境界、あれば市の中の道
        self.assertEqual((it[3]['t'], it[3]['date'], it[3].get('areas')), ('可搬', '2026-12-11', [0]))
        self.assertIn('lines', it[4])


if __name__ == '__main__':
    unittest.main()
