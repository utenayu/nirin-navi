# -*- coding: utf-8 -*-
"""可搬式オービス実施予定の PDF を表にする台本（pipeline/police_kahan.py）の試験。
罫線と字の並びを作って読み方を確かめ、手元に本物の PDF があればそれも手で作った表と比べる。
実行方法: .venv/bin/python -m unittest tests.test_police_kahan -v（リポジトリの最上位で）"""
import csv
import os
import shutil
import sys
import tempfile
import unittest
from unittest import mock

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
sys.path.insert(0, os.path.join(ROOT, 'pipeline'))
import police_kahan as K  # noqa: E402

FULL = 229.5   # 幅いっぱいの横線（日付の組の境目）
LEFT = 182.8
SPLIT = 249.4  # 場所の列の左端（同じ日の場所の境目の短い線）


def table(groups, extra_texts=()):
    """groups = [(日付の字, [場所の字, ...]), ...] → (横線, 字)。本物と同じく、日付の字は組の上下の真ん中に置く。"""
    lines = [(LEFT, 790.0, FULL), (LEFT, 775.0, FULL)]
    texts = [(196.0, 782.0, '可搬式オービス'), (312.0, 782.0, '実施予定場所等')]
    y = 775.0
    for date, places in groups:
        top = y
        for k, p in enumerate(places):
            texts.append((320.0, y - 9.0, p))
            y -= 13.0
            if k < len(places) - 1:
                lines.append((SPLIT, y, FULL - (SPLIT - LEFT)))
        lines.append((LEFT, y, FULL))
        texts.append((198.0, (top + y) / 2 - 3.0, date))
    texts.append((180.0, 60.0, '※ここで掲載された日・場所以外でも実施する場合がありますので、注意してください。'))
    texts.extend(extra_texts)
    return lines, texts


class ParseTest(unittest.TestCase):
    def test_groups_by_rules(self):
        lines, texts = table([
            ('12月1日(火)', ['瀬戸市内', '岡崎市内']),
            ('12月3日(木)', ['津島市内', '春日井市内　国道１９号', '豊橋市内']),
            ('12月9日(水)', ['江南市内']),
        ])
        self.assertEqual(K.parse(lines, texts, 2026), [
            ('2026-12-01', '瀬戸市内', ''),
            ('2026-12-01', '岡崎市内', ''),
            ('2026-12-03', '津島市内', ''),
            ('2026-12-03', '春日井市内', '国道19号'),
            ('2026-12-03', '豊橋市内', ''),
            ('2026-12-09', '江南市内', ''),
        ])

    def test_date_nearer_to_next_group(self):
        # 5 か所の組の最後の場所は、次の日付の字の方が高さが近い。行の近さでなく罫線で分ける
        lines, texts = table([
            ('12月18日(金)', ['高浜市内', '津島市内', '常滑市内　国道１５５号', '日進市内', '安城市内']),
            ('12月21日(月)', ['江南市内']),
        ])
        rows = K.parse(lines, texts, 2026)
        self.assertEqual([r[0] for r in rows].count('2026-12-18'), 5)
        self.assertEqual(rows[-1], ('2026-12-21', '江南市内', ''))

    def test_errors(self):
        # 場所の無い日付
        lines, texts = table([('12月1日(火)', ['瀬戸市内'])])
        lines.append((LEFT, 700.0, FULL))
        lines.append((LEFT, 680.0, FULL))
        texts.append((198.0, 690.0, '12月2日(水)'))
        with self.assertRaisesRegex(K.KahanError, '場所が無い'):
            K.parse(lines, texts, 2026)
        # 表の外に場所のような字（読み落とし）
        lines, texts = table([('12月1日(火)', ['瀬戸市内'])], [(320.0, 40.0, '岡崎市内')])
        with self.assertRaisesRegex(K.KahanError, '表の組に入らない'):
            K.parse(lines, texts, 2026)
        # 場所の形が違う
        lines, texts = table([('12月1日(火)', ['瀬戸駅前'])])
        with self.assertRaisesRegex(K.KahanError, '場所の形'):
            K.parse(lines, texts, 2026)
        # 月が 2 つ
        lines, texts = table([('12月31日(木)', ['瀬戸市内']), ('1月4日(月)', ['岡崎市内'])])
        with self.assertRaises(K.KahanError):
            K.parse(lines, texts, 2026)
        # 罫線が無い
        with self.assertRaisesRegex(K.KahanError, '罫線'):
            K.parse([], [(198.0, 700.0, '12月1日(火)')], 2026)

    def test_year_from_name(self):
        self.assertEqual(K.year_from_name('data/police/R8.12kahanshiki.pdf'), 2026)
        self.assertEqual(K.year_from_name('R9.1kahanshiki.pdf'), 2027)
        self.assertIsNone(K.year_from_name('kahanshiki.pdf'))


class MainTest(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.dir)
        self.tab = table([('12月1日(火)', ['瀬戸市内', '岡崎市内'])])

    def run_main(self, *args):
        argv = ['police_kahan.py', 'R8.12kahanshiki.pdf', '--out-dir', self.dir, '--towns', os.path.join(self.dir, 'なし.json')] + list(args)
        with mock.patch.object(K, 'read_pdf', return_value=self.tab), mock.patch.object(sys, 'argv', argv), \
                mock.patch('builtins.print'):
            K.main()

    def read(self):
        with open(os.path.join(self.dir, '可搬式_2026-12.csv'), encoding='utf-8') as f:
            return list(csv.reader(f))

    def test_write_and_protect(self):
        self.run_main()
        self.assertEqual(self.read(), [['実施予定日', '場所', '路線'], ['2026-12-01', '瀬戸市内', ''], ['2026-12-01', '岡崎市内', '']])
        self.run_main()   # 同じ中身ならそのまま
        self.tab = table([('12月1日(火)', ['瀬戸市内'])])
        with self.assertRaises(SystemExit):
            self.run_main()   # 違う中身は --force が無ければ書き換えない
        self.assertEqual(len(self.read()), 3)
        self.run_main('--force')
        self.assertEqual(len(self.read()), 2)


PDF = os.path.join(ROOT, 'data', 'police', 'R8.12kahanshiki.pdf')
CSV = os.path.join(ROOT, 'pipeline', 'police', '可搬式_2026-12.csv')


@unittest.skipUnless(os.path.exists(PDF), '本物の PDF（data/police、Git に入れない）が手元に無い')
class RealPdfTest(unittest.TestCase):
    def test_matches_hand_made_table(self):
        rows = K.parse(*K.read_pdf(PDF), 2026)
        with open(CSV, encoding='utf-8') as f:
            want = [tuple(r) for r in list(csv.reader(f))[1:]]
        self.assertEqual(rows, want)


if __name__ == '__main__':
    unittest.main()
