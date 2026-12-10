# -*- coding: utf-8 -*-
"""コンビニ・ガソリンスタンドの一覧（pipeline/build_pois.py）の試験。小さな OSM を作って一覧にする。
実行方法: .venv/bin/python -m unittest tests.test_pois -v（リポジトリの最上位で）"""
import json
import os
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pipeline'))
import build_pois as P  # noqa: E402

OSM = """<?xml version='1.0' encoding='UTF-8'?>
<osm version='0.6'>
<node id='1' version='1' lat='35.0000000' lon='137.0000000'><tag k='shop' v='convenience'/><tag k='brand' v='セブン-イレブン'/><tag k='name' v='セブン-イレブン 名古屋駅前店'/></node>
<node id='2' version='1' lat='35.0001000' lon='137.0001000'/>
<node id='3' version='1' lat='35.0001000' lon='137.0003000'/>
<node id='4' version='1' lat='35.0003000' lon='137.0003000'/>
<node id='5' version='1' lat='35.0003000' lon='137.0001000'/>
<node id='6' version='1' lat='35.0100000' lon='137.0100000'><tag k='amenity' v='fuel'/></node>
<node id='7' version='1' lat='35.0200000' lon='137.0200000'><tag k='shop' v='bakery'/><tag k='name' v='パン'/></node>
<node id='8' version='1' lat='36.5000000' lon='138.5000000'><tag k='amenity' v='fuel'/><tag k='brand' v='ENEOS'/></node>
<node id='9' version='1' lat='35.0100500' lon='137.0100000'><tag k='amenity' v='fuel'/><tag k='name' v='出光 本町SS'/></node>
<node id='10' version='1' lat='35.0300000' lon='137.0300000'><tag k='shop' v='convenience'/><tag k='brand:ja' v='ローソン'/><tag k='brand' v='Lawson'/></node>
<node id='11' version='1' lat='35.0400000' lon='137.0400000'><tag k='highway' v='speed_camera'/><tag k='direction' v='forward'/></node>
<node id='12' version='1' lat='36.0400000' lon='138.0400000'><tag k='highway' v='speed_camera'/></node>
<node id='13' version='1' lat='35.0500000' lon='137.0500000'/>
<node id='14' version='1' lat='35.0510000' lon='137.0500000'/>
<node id='20' version='1' lat='35.0600000' lon='137.0600000'><tag k='amenity' v='motorcycle_parking'/><tag k='name' v='栄バイク駐車場'/><tag k='fee' v='yes'/><tag k='capacity' v='30'/><tag k='opening_hours' v='24/7'/></node>
<node id='21' version='1' lat='35.0600800' lon='137.0600000'><tag k='amenity' v='motorcycle_parking'/></node>
<node id='22' version='1' lat='35.0700000' lon='137.0700000'><tag k='amenity' v='motorcycle_parking'/><tag k='access' v='private'/><tag k='operator' v='会社'/></node>
<node id='23' version='1' lat='35.0800000' lon='137.0800000'><tag k='amenity' v='parking'/><tag k='motorcycle' v='yes'/><tag k='fee' v='no'/></node>
<node id='24' version='1' lat='35.0900000' lon='137.0900000'><tag k='amenity' v='parking'/><tag k='name' v='車だけ'/></node>
<node id='25' version='1' lat='35.0950000' lon='137.0950000'><tag k='amenity' v='bicycle_parking'/><tag k='moped' v='yes'/><tag k='access' v='customers'/></node>
<node id='26' version='1' lat='35.0960000' lon='137.0960000'><tag k='amenity' v='bicycle_parking'/></node>
<node id='30' version='1' lat='35.0700000' lon='137.0100000'><tag k='highway' v='traffic_signals'/></node>
<node id='31' version='1' lat='35.0701000' lon='137.0100000'><tag k='highway' v='traffic_signals'/></node>
<node id='32' version='1' lat='35.0710000' lon='137.0100000'><tag k='highway' v='traffic_signals'/><tag k='crossing' v='traffic_signals'/></node>
<node id='33' version='1' lat='36.0700000' lon='138.0100000'><tag k='highway' v='traffic_signals'/></node>
<way id='99' version='1'><nd ref='13'/><nd ref='14'/><tag k='highway' v='primary'/><tag k='name' v='国道'/></way>
<way id='100' version='1'><nd ref='2'/><nd ref='3'/><nd ref='4'/><nd ref='5'/><nd ref='2'/><tag k='building' v='yes'/><tag k='shop' v='convenience'/></way>
</osm>
"""


class PoisTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp()
        osm = os.path.join(cls.dir, 'a.osm')
        with open(osm, 'w', encoding='utf-8') as f:
            f.write(OSM)
        out = os.path.join(cls.dir, 'out')
        assert P.main([osm, out, '--bbox', '136.9,34.9,137.1,35.1']) == 0
        with open(os.path.join(out, 'pois.json'), encoding='utf-8') as f:
            cls.data = json.load(f)
        with open(os.path.join(out, 'signals.json'), encoding='utf-8') as f:
            cls.signals = json.load(f)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir)

    def test_items(self):
        self.assertEqual(self.data['kinds'], ['コンビニ', 'ガソリン'])
        # 建物の way（名前なし・約 25 m 先）は店の点と重ねて 1 つ、給油の 2 点（約 6 m）も 1 つ（名前のある方）。
        # パン屋と範囲の外は入れない
        self.assertEqual(self.data['items'], [
            [0, 13700000, 3500000, 'セブン-イレブン'],
            [0, 13703000, 3503000, 'ローソン'],
            [1, 13701000, 3501005, '出光 本町SS'],
        ])

    def test_cameras(self):
        # 速度取締機は items と別の項目。範囲の外は入れない。道の線は印にならない
        self.assertEqual(self.data['cameras'], [[13704000, 3504000]])

    def test_parking(self):
        # バイク駐車場・二輪可の駐車場と駐輪場。従業員用（private）・車だけの駐車場・ただの駐輪場は入れない。
        # 約 9 m の 2 点は 1 つ（名前のある方）
        self.assertEqual(self.data['parking'], [
            [13706000, 3506000, '栄バイク駐車場', '有料・30台・24時間'],
            [13708000, 3508000, '', '無料'],
            [13709500, 3509500, '', '利用者のみ・駐輪場'],
        ])
        self.assertFalse(P.is_moto_parking({'amenity': 'motorcycle_parking', 'name': '従業員駐輪場'}))
        self.assertTrue(P.is_moto_parking({'amenity': 'motorcycle_parking', 'name': '高蔵寺駅南口バイク駐車場'}))
        # 駐車場は items（コンビニ・ガソリン）に混ぜない
        self.assertEqual(len(self.data['items']), 3)

    def test_signals(self):
        # 約 11 m の 2 点（交差点の向きごと）は 1 つ、約 110 m 先の横断歩道の信号は別。範囲の外は入れない。平らな並び
        self.assertEqual(self.signals['signals'], [13701000, 3507000, 13701000, 3507100])
        self.assertNotIn('signals', self.data)

    def test_kind_and_label(self):
        self.assertEqual(P.kind_of({'shop': 'convenience'}), 0)
        self.assertEqual(P.kind_of({'amenity': 'fuel'}), 1)
        self.assertIsNone(P.kind_of({'amenity': 'charging_station'}))
        self.assertEqual(P.label_of({'brand': 'ENEOS', 'name': 'ENEOS 本町'}), 'ENEOS')
        self.assertEqual(P.label_of({}), '')

    def test_far_points_kept(self):
        # 50 m 離れた同じ種類は別の店
        items = P.dedupe([(0, 137.0, 35.0, 'A'), (0, 137.0, 35.00045, 'B')])
        self.assertEqual(len(items), 2)


if __name__ == '__main__':
    unittest.main()
