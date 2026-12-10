# -*- coding: utf-8 -*-
"""pipeline/jartic.py の試験（車種・条件の読み取り、照合）。
実行: .venv/bin/python -m unittest discover -s tests -v（リポジトリの最上位で）"""
import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'pipeline'))
import jartic as J  # noqa: E402

PH = J.PLACEHOLDER_D


def row(kind='11', target=(), exclude=(), coords='', shape='2', dir_code='', speed='', lanes='', cond=''):
    """170 列の行を作る。target / exclude は (開始, 終了, 曜日, A, B, C, D) の組の並び。"""
    r = [''] * 170
    r[J.COL['kind']] = kind
    r[J.COL['shape']] = shape
    r[J.COL['coords']] = coords
    r[J.COL['dir_code']] = dir_code
    r[J.COL['speed']] = speed
    r[J.COL['lanes']] = lanes
    r[J.COL['cond']] = cond
    for base, sets in ((J.COL['target'], target), (J.COL['exclude'], exclude)):
        for k in range(5):
            b = base + 9 * k
            r[b + 2], r[b + 3] = '0', '0'      # 実データは使わない組も時間 0-0
        for k, (t0, t1, wd, a, bb, c, d) in enumerate(sets):
            b = base + 9 * k
            r[b + 2], r[b + 3], r[b + 4] = t0, t1, wd
            r[b + 5], r[b + 6], r[b + 7], r[b + 8] = a, bb, c, d
    return r


class VehicleMask(unittest.TestCase):
    def test_codes(self):
        self.assertEqual(J.vehicle_mask('1', '', '', ''), (J.ALL, True))                     # 車両
        self.assertEqual(J.vehicle_mask('10', '', '', ''), (J.SMALL | J.MOTO, True))         # 自動車
        self.assertEqual(J.vehicle_mask('', '', '', '1'), (J.ALL, True))                     # 二輪
        self.assertEqual(J.vehicle_mask('', '', '', '10'), (J.SMALL | J.MOTO, True))         # 自二輪
        self.assertEqual(J.vehicle_mask('', '', '', '1000'), (J.MOPED, True))                # 原付
        self.assertEqual(J.vehicle_mask('', '', '', '10000'), (J.SMALL, True))               # 小二輪
        self.assertEqual(J.vehicle_mask('', '', '', '100000'), (0, True))                    # 軽車両
        self.assertEqual(J.vehicle_mask('', '', '10000000', ''), (0, True))                  # 小特
        self.assertEqual(J.vehicle_mask('', '', '', PH), (0, False))                         # 仮の「その他」
        self.assertEqual(J.vehicle_mask('', '', '', ''), (0, False))


class Rule(unittest.TestCase):
    def test_oneway_except_bicycle(self):
        # 愛知の一方通行の 86%: 1 組目が時間・曜日と仮の値、2・3 組目が自動車と原付（＝自転車を除く）
        r = row('11', target=[('0', '2400', '9', '', '', '', PH), ('0', '0', '', '10', '', '', ''),
                              ('0', '0', '', '', '', '', '1000')],
                exclude=[('0', '2400', '9', '', '', '', PH), ('0', '0', '', '', '', '', PH)])
        self.assertEqual(J.make_rule(r), {'m': J.ALL, 'w': None})

    def test_only_cars(self):
        # 自動車だけ（原付は対象外）
        r = row('11', target=[('0', '2400', '9', '', '', '', PH), ('0', '0', '', '10', '', '', '')])
        self.assertEqual(J.make_rule(r), {'m': J.SMALL | J.MOTO, 'w': None})

    def test_no_vehicle_given_means_all(self):
        r = row('112', target=[('0', '2400', '9', '', '', '', '')])
        self.assertEqual(J.make_rule(r), {'m': J.ALL, 'w': None})

    def test_time_window(self):
        # 7:00-9:00 土日（曜日コード 1）車両
        r = row('5', target=[('700', '900', '1', '1', '', '', '')])
        self.assertEqual(J.make_rule(r), {'m': J.ALL, 'w': [[700, 900, 1]]})

    def test_over_midnight(self):
        r = row('5', target=[('2100', '600', '9', '1', '', '', '')])
        self.assertEqual(J.make_rule(r), {'m': J.ALL, 'w': [[2100, 600, 0]]})

    def test_light_vehicle_only(self):
        # 軽車両だけの通行止めは二輪に関係しない
        r = row('5', target=[('0', '2400', '9', '', '', '', '100000')])
        self.assertEqual(J.make_rule(r)['m'], 0)

    def test_exclusion(self):
        # 車両通行止め（原付を除く）
        r = row('5', target=[('0', '2400', '9', '1', '', '', '')], exclude=[('0', '2400', '9', '', '', '', '1000')])
        self.assertEqual(J.make_rule(r), {'m': J.SMALL | J.MOTO, 'w': None})

    def test_text_condition_flagged(self):
        r = row('5', target=[('0', '2400', '99', '1', '', '', '')], cond='祝日を除く')
        rule = J.make_rule(r)
        self.assertIn('規制条件の文字', rule['q'])


class Coords(unittest.TestCase):
    def test_parse(self):
        self.assertEqual(J.parse_coords('136.9 35.1;136.91 35.11'), [[(136.9, 35.1), (136.91, 35.11)]])
        self.assertEqual(J.parse_coords('136.9 35.1;136.91 35.11/137 35;137.1 35'),
                         [[(136.9, 35.1), (136.91, 35.11)], [(137.0, 35.0), (137.1, 35.0)]])
        self.assertEqual(J.parse_coords(''), [])


def make_graph():
    """十字路（中心 0,0 から東西南北に 100 m）と、東の先の 1 区間（100→200 m、曲がり 1 回）の道路網。"""
    proj = J.Proj(137.0, 35.0)
    # 節点: 0 中心, 1 東, 2 北, 3 西, 4 南, 5 東の先
    pts_xy = {0: (0, 0), 1: (100, 0), 2: (0, 100), 3: (-100, 0), 4: (0, -100), 5: (200, 0)}
    lon = {}
    lat = {}
    for k, (x, y) in pts_xy.items():
        lo, la = proj.lonlat(x, y)
        lon[k], lat[k] = float(lo), float(la)
    # 区間: (始点の節点, 終点の節点, 途中の点 [(x,y)])
    segs = [(0, 1, []), (0, 2, []), (0, 3, []), (0, 4, []), (1, 5, [(150, 10)])]
    shape_lon, shape_lat, first, last = [], [], [], []
    for u, v, mid in segs:
        first.append(len(shape_lon))
        for p in [pts_xy[u]] + mid + [pts_xy[v]]:
            lo, la = proj.lonlat(*p)
            shape_lon.append(int(round(float(lo) * 1e7)))
            shape_lat.append(int(round(float(la) * 1e7)))
        last.append(len(shape_lon) - 1)
    # 有向の辺（両方向）。CSR は始点の順
    edges = []
    for s, (u, v, _) in enumerate(segs):
        edges.append((u, v, s, 0))
        edges.append((v, u, s, J.F_REVERSED))
    edges.sort(key=lambda e: e[0])
    n = 6
    csr = np.zeros(n + 1, np.uint32)
    for e in edges:
        csr[e[0] + 1] += 1
    csr = np.cumsum(csr).astype(np.uint32)
    cls = J.HIGHWAY_CLASS['residential'] << J.CLASS_SHIFT
    core = {
        'node_lon': np.array([int(round(lon[k] * 1e7)) for k in range(n)], np.int32),
        'node_lat': np.array([int(round(lat[k] * 1e7)) for k in range(n)], np.int32),
        'csr_offset': csr,
        'edge_to': np.array([e[1] for e in edges], np.uint32),
        'edge_seg': np.array([e[2] for e in edges], np.uint32),
        'edge_flags': np.array([e[3] | cls | 7 for e in edges], np.uint16),
    }
    shape = {'seg_first': np.array(first, np.uint32), 'seg_last': np.array(last, np.uint32),
             'shape_lon': np.array(shape_lon, np.int32), 'shape_lat': np.array(shape_lat, np.int32)}
    return J.Graph(core, shape, proj), proj


class Matching(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.g, cls.proj = make_graph()

    def ll(self, x, y):
        lo, la = self.proj.lonlat(x, y)
        return '%.7f %.7f' % (float(lo), float(la))

    def test_graph(self):
        g = self.g
        self.assertEqual(list(g.degree), [4, 2, 1, 1, 1, 1])
        self.assertAlmostEqual(g.seg_len[0], 100.0, delta=0.5)
        self.assertAlmostEqual(g.seg_len[4], 2 * np.hypot(50, 10), delta=0.5)

    def test_stop_toward_center(self):
        # 北の道の、中心から 8 m・道から 2 m ずれた一時停止 → 南向き（180 度）に中心へ進む車が止まる
        rows = [row('63', shape='1', coords=self.ll(2, 8))]
        res = J.build(rows, self.g, log=lambda *a: None)
        self.assertEqual(len(res['stops']), 1)
        lon, lat, brg, node, dist = res['stops'][0]
        self.assertEqual(node, 0)
        self.assertAlmostEqual(brg, 180.0, delta=1)
        self.assertAlmostEqual(dist, 8.0, delta=0.5)

    def test_speed_line_follows_curve(self):
        # 東の道を西から東へ 0→200 m（曲がりの手前で 2 点だけの直線でも 10 m 以内）
        coords = ';'.join(self.ll(x, y) for x, y in [(5, 1), (100, 2), (150, 9), (195, 1)])
        rows = [row('112', coords=coords, speed='40', target=[('0', '2400', '9', '', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual(sorted(res['speed_seg']), [0, 4])
        self.assertEqual(res['speed_seg'][0][0], 40)
        self.assertEqual(res['rules'][res['speed_seg'][0][1]], {'m': J.ALL, 'w': None})

    def test_oneway_direction(self):
        # 北の道: 座標は禁止の向きの順（北の端→中心）＝ 南向きが禁止。区間 1 の形は 中心→北 なので逆向き(-1)
        coords = ';'.join(self.ll(x, y) for x, y in [(0, 95), (0, 5)])
        rows = [row('11', coords=coords, dir_code='1', target=[('0', '2400', '9', '1', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual([(s, sign) for s, sign, _ in res['oneway']], [(1, -1)])
        # 指定（2）なら座標は通れる向きの順 → 禁止は形の順（中心→北）
        rows = [row('11', coords=coords, dir_code='2', target=[('0', '2400', '9', '1', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual([(s, sign) for s, sign, _ in res['oneway']], [(1, 1)])

    def test_cross_road_not_matched(self):
        # 西の道に直交する線は合わない
        coords = ';'.join(self.ll(x, y) for x, y in [(-50, -40), (-50, 40)])
        rows = [row('112', coords=coords, speed='30', target=[('0', '2400', '9', '', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual(res['speed_seg'], {})

    def test_two_step(self):
        # 信号のある中心。東の道（両方向）に帯数 ３（全角）→「かも」、北の道に 6 →「確か」、西の道は帯数なし
        east = ';'.join(self.ll(x, y) for x, y in [(5, 1), (95, 1)])
        north = ';'.join(self.ll(x, y) for x, y in [(1, 5), (1, 95)])
        rows = [row('98', shape='1', coords=self.ll(3, 3)),
                row('20', coords=east, lanes='３'), row('20', coords=north, lanes='6')]
        res = J.build(rows, self.g)
        ts = J.two_step(res, self.g)
        self.assertEqual(list(ts), [0])
        sure, maybe = ts[0]
        self.assertEqual(sure, [180])     # 北から南へ入る
        self.assertEqual(maybe, [270])    # 東から西へ入る
        # 経路探索用の一覧（twostep.json）に節点の番号・座標・向きが出る
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            J.write_outputs(res, self.g, d, 0.1, {'jartic': 'test'})
            with open(os.path.join(d, 'twostep.json'), encoding='utf-8') as f:
                (n, lon, lat, s2, m2), = json.load(f)['nodes']
            self.assertEqual((n, s2, m2), (0, [180], [270]))
            x, y = self.g.proj.lonlat(self.g.nx[0], self.g.ny[0])
            self.assertAlmostEqual(lon, float(x), places=6)
            self.assertAlmostEqual(lat, float(y), places=6)
        # 小回りの標識があれば出さない
        res = J.build(rows + [row('56', shape='1', coords=self.ll(-4, 2))], self.g)
        self.assertEqual(J.two_step(res, self.g), {})
        # 東の道が法律上の一方通行（JARTIC の一方通行。西向きに入る向きだけ通れる）なら帯数 3 で「確か」
        ow = ';'.join(self.ll(x, y) for x, y in [(5, 1), (95, 1)])     # 禁止の向きの順＝東向きが禁止
        res = J.build(rows + [row('11', coords=ow, dir_code='1', target=[('0', '2400', '9', '1', '', '', '')])], self.g)
        sure, maybe = J.two_step(res, self.g)[0]
        self.assertEqual((sorted(sure), maybe), ([180, 270], []))

    def test_lane_info(self):
        # 東の道（両方向）に帯数 4 → 東から入る向き（270）は片側 2 車線以上が確か。北の道の帯数 ３ は決められないので付けない。
        # 南の道の中心の 8 m 手前までの進行方向別通行区分 → 南から入る向き（0）に印。西の道の交差点から遠い区分は合わない
        east = ';'.join(self.ll(x, y) for x, y in [(5, 1), (95, 1)])
        north = ';'.join(self.ll(x, y) for x, y in [(1, 5), (1, 95)])
        south = ';'.join(self.ll(x, y) for x, y in [(1, -50), (1, -8)])
        west = ';'.join(self.ll(x, y) for x, y in [(-40, 1), (-70, 1)])
        rows = [row('20', coords=east, lanes='4'), row('20', coords=north, lanes='３'),
                row('58', coords=south), row('58', coords=west)]
        res = J.build(rows, self.g, log=lambda *a: None)
        lanes, stats = J.lane_info(res, self.g)
        self.assertEqual(dict(lanes), {0: {270: J.LANE_MULTI, 0: J.LANE_SHINPOU}})
        self.assertEqual(stats['進行方向別:入り方に合った'], 1)
        self.assertEqual(stats['進行方向別:交差点に合わない'], 1)
        # 点 1 個の行: 東の道の中心から 12 m・道から 3 m → 東から入る向きに印。交差点から 60 m の点は合わない
        res_pt = J.build([row('58', coords=self.ll(12, 3)), row('58', coords=self.ll(1, 60))], self.g, log=lambda *a: None)
        lanes_pt, stats_pt = J.lane_info(res_pt, self.g)
        self.assertEqual(dict(lanes_pt), {0: {270: J.LANE_SHINPOU}})
        self.assertEqual((stats_pt['進行方向別:入り方に合った'], stats_pt['進行方向別:交差点に合わない']), (1, 1))
        # 法律上の一方通行（西向きだけ通れる）なら帯数 2 で確か
        ow = ';'.join(self.ll(x, y) for x, y in [(5, 1), (95, 1)])
        rows2 = [row('20', coords=east, lanes='２'), row('11', coords=ow, dir_code='1', target=[('0', '2400', '9', '1', '', '', '')])]
        lanes2, _ = J.lane_info(J.build(rows2, self.g, log=lambda *a: None), self.g)
        self.assertEqual(dict(lanes2), {0: {270: J.LANE_MULTI}})
        # 両方向の道の帯数 ２ は付けない
        lanes3, _ = J.lane_info(J.build([row('20', coords=east, lanes='２')], self.g, log=lambda *a: None), self.g)
        self.assertEqual(dict(lanes3), {})
        # 書き出し（lanes.json）に節点の番号・座標・向きと印が出る
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            J.write_outputs(res, self.g, d, 0.1, {'jartic': 'test'})
            with open(os.path.join(d, 'lanes.json'), encoding='utf-8') as f:
                (n, lon, lat, by), = json.load(f)['nodes']
            self.assertEqual((n, by), (0, [[0, J.LANE_SHINPOU], [270, J.LANE_MULTI]]))

    def test_write_outputs(self):
        import json
        import tempfile
        coords = ';'.join(self.ll(x, y) for x, y in [(5, 1), (95, 1)])
        rows = [row('63', shape='1', coords=self.ll(2, 8)),
                row('112', coords=coords, speed='40', target=[('0', '2400', '9', '', '', '', '')]),
                row('5', coords=coords, target=[('0', '2400', '9', '', '', '', '100000')])]   # 軽車両だけ→出さない
        res = J.build(rows, self.g)
        with tempfile.TemporaryDirectory() as d:
            m = J.write_outputs(res, self.g, d, 0.1, {'jartic': 'test'})
            self.assertEqual(m['counts'], {'一時停止': 1, '最高速度の区間': 1})
            (key, info), = m['cells'].items()
            with open(os.path.join(d, info['file']), encoding='utf-8') as f:
                cell = json.load(f)
            self.assertEqual(len(cell['stop']), 1)
            self.assertEqual(cell['stop'][0][2], 180)
            self.assertEqual(cell['spd'][0][0], 40)
            self.assertEqual(cell['spd'][0][3], 0, '一般道の線')
            self.assertEqual(cell['cl'], [])
            with open(os.path.join(d, 'segments.json'), encoding='utf-8') as f:
                seg = json.load(f)
            self.assertEqual([s[0] for s in seg['speed']], [0])
            with open(os.path.join(d, 'twostep.json'), encoding='utf-8') as f:
                self.assertEqual(json.load(f)['nodes'], [])   # 信号機が無いので二段階右折は無い

    def test_signal_node(self):
        rows = [row('98', shape='1', coords=self.ll(6, -4)), row('98', shape='1', coords=self.ll(95, 3))]
        res = J.build(rows, self.g)
        self.assertEqual(res['signal_nodes'], {0})          # 東の節点 1 は次数 2 なので交差点でない
        self.assertEqual(res['stats']['信号機:交差点に合わない'], 1)


def make_parallel_graph(gap=6, mw_cls='motorway'):
    """一般道（y=0、区間 0）と、その真上を gap m ずれて並ぶ高架の高速（y=gap、区間 1）。どちらも西→東に 200 m。"""
    proj = J.Proj(137.0, 35.0)
    pts = {0: (0, 0), 1: (200, 0), 2: (0, gap), 3: (200, gap)}
    segs = [(0, 1), (2, 3)]
    shape_lon, shape_lat, first, last = [], [], [], []
    for u, v in segs:
        first.append(len(shape_lon))
        for p in (pts[u], pts[v]):
            lo, la = proj.lonlat(*p)
            shape_lon.append(int(round(float(lo) * 1e7)))
            shape_lat.append(int(round(float(la) * 1e7)))
        last.append(len(shape_lon) - 1)
    road = (J.HIGHWAY_CLASS['residential'] << J.CLASS_SHIFT) | 7
    # 高速は片方向（西→東）だけ。126cc 以上だけ通れる（graph_format の F_MOTO = 4）
    mw = (J.HIGHWAY_CLASS[mw_cls] << J.CLASS_SHIFT) | J.F_MOTORWAY | 4
    edges = [(0, 1, 0, road), (1, 0, 0, road | J.F_REVERSED), (2, 3, 1, mw)]
    edges.sort(key=lambda e: e[0])
    n = 4
    csr = np.zeros(n + 1, np.uint32)
    for e in edges:
        csr[e[0] + 1] += 1
    csr = np.cumsum(csr).astype(np.uint32)
    core = {
        'node_lon': np.array([int(round(float(proj.lonlat(*pts[k])[0]) * 1e7)) for k in range(n)], np.int32),
        'node_lat': np.array([int(round(float(proj.lonlat(*pts[k])[1]) * 1e7)) for k in range(n)], np.int32),
        'csr_offset': csr,
        'edge_to': np.array([e[1] for e in edges], np.uint32),
        'edge_seg': np.array([e[2] for e in edges], np.uint32),
        'edge_flags': np.array([e[3] for e in edges], np.uint16),
    }
    shape = {'seg_first': np.array(first, np.uint32), 'seg_last': np.array(last, np.uint32),
             'shape_lon': np.array(shape_lon, np.int32), 'shape_lat': np.array(shape_lat, np.int32)}
    return J.Graph(core, shape, proj), proj


class UnderMotorway(unittest.TestCase):
    """高架の高速の下の一般道の規制を、高速に当てない（2026-12-11 の模擬走行で見つけた誤り）。"""

    @classmethod
    def setUpClass(cls):
        cls.g, cls.proj = make_parallel_graph()

    def line(self, y):
        pts = [(10, y), (190, y)]
        return ';'.join('%.7f %.7f' % tuple(float(v) for v in self.proj.lonlat(x, yy)) for x, yy in pts)

    def test_graph_marks_motorway(self):
        self.assertEqual(list(self.g.seg_mw), [False, True])

    def test_oneway_goes_to_surface_road(self):
        # 線は高速の方に近い（y=4: 高速まで 2 m・一般道まで 4 m）が、一方通行は一般道（区間 0）に当てる
        rows = [row('11', coords=self.line(4), dir_code='1', target=[('0', '2400', '9', '1', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual([s for s, _, _ in res['oneway']], [0])
        self.assertEqual(res['stats']['高速の区間に当たった:' + J.KINDS['11']], 0)

    def test_closure_goes_to_surface_road(self):
        rows = [row('5', coords=self.line(4), target=[('0', '2400', '9', '1', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual([s for s, _, _ in res['closures']], [0])

    def test_speed_still_nearest(self):
        # 最高速度は今までどおりいちばん近い区間（高速の制限速度の規制もあるので外さない）。数は集計に出る
        rows = [row('112', coords=self.line(4), speed='60', target=[('0', '2400', '9', '', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual(sorted(res['speed_seg']), [1])
        self.assertEqual(res['stats']['高速の区間に当たった:' + J.KINDS['112']], 1)
        self.assertEqual(res['stats']['最高速度:高速から一般道へ移した線'], 0, '60 キロは高速の規制もありうるので移さない')

    def test_low_speed_moves_to_surface_road(self):
        # 40 キロの線が高架の方に近くても、一般道によく重なるので一般道（区間 0）の規制にする
        rows = [row('112', coords=self.line(4), speed='40', target=[('0', '2400', '9', '', '', '', '')])]
        res = J.build(rows, self.g)
        self.assertEqual(sorted(res['speed_seg']), [0])
        self.assertEqual(res['stats']['最高速度:高速から一般道へ移した線'], 1)

    def test_low_speed_on_ramp_stays(self):
        # 出入口（motorway_link）に当たった 40 キロは当て直さない（ランプ本来の規制を横の一般道へ移さない）
        g, proj = make_parallel_graph(mw_cls='motorway_link')
        coords = ';'.join('%.7f %.7f' % tuple(float(v) for v in proj.lonlat(x, 4)) for x in (10, 190))
        rows = [row('112', coords=coords, speed='40', target=[('0', '2400', '9', '', '', '', '')])]
        res = J.build(rows, g)
        self.assertEqual(sorted(res['speed_seg']), [1])
        self.assertEqual(res['stats']['最高速度:高速から一般道へ移した線'], 0)

    def test_low_speed_on_motorway_only_stays(self):
        # 一般道から 40 m 離れた高速の上の 40 キロ（料金所の前後など）は高速に残す
        g, proj = make_parallel_graph(gap=40)
        coords = ';'.join('%.7f %.7f' % tuple(float(v) for v in proj.lonlat(x, 40)) for x in (10, 190))
        rows = [row('112', coords=coords, speed='40', target=[('0', '2400', '9', '', '', '', '')])]
        res = J.build(rows, g)
        self.assertEqual(sorted(res['speed_seg']), [1])
        self.assertEqual(res['stats']['最高速度:高速から一般道へ移した線'], 0)

    def test_cells_mark_motorway_speed(self):
        # 升の速度の線の 4 つ目は高速の線か（アプリが高架の上下で使い分ける）
        rows = [row('112', coords=self.line(4), speed='60', target=[('0', '2400', '9', '', '', '', '')]),
                row('112', coords=self.line(1), speed='40', target=[('0', '2400', '9', '', '', '', '')])]
        res = J.build(rows, self.g)
        import json
        import tempfile
        with tempfile.TemporaryDirectory() as d:
            m = J.write_outputs(res, self.g, d, 0.1, {'jartic': 'test'})
            spd = []
            for info in m['cells'].values():
                with open(os.path.join(d, info['file']), encoding='utf-8') as f:
                    spd += json.load(f)['spd']
        self.assertEqual(sorted((x[0], x[3]) for x in spd), [(40, 0), (60, 1)])


if __name__ == '__main__':
    unittest.main()
