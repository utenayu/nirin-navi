# -*- coding: utf-8 -*-
"""愛知県警察「可搬式オービス実施予定」の PDF（毎月）を表（pipeline/police/可搬式_YYYY-MM.csv）にする。

PDF は県警のページ（https://www.pref.aichi.jp/police/koutsu/ko-shidou/sokudokanri-sho.html ）から
ブラウザで保存して data/police に置く（サイトは機械の取得を断るため、取得は手で行う）。

読み方: 表の罫線で組を分ける。幅いっぱいの横線が日付の組の境目、右の列だけの短い横線が同じ日の場所の境目。
日付の字は組の上下の真ん中に置かれていて、行の並びだけでは隣の日と取り違えるため（2026-12 の PDF で 6 か所）。

使い方:
  .venv/bin/python pipeline/police_kahan.py data/police/R8.12kahanshiki.pdf
    [--year 2026] [--towns web/public/data/address/towns.json] [--force]
年は省くとファイル名の「R8.12」（令和 8 年）から決める。読めない形・住所の索引に無い市区町村があれば止める。
"""
import argparse
import csv
import os
import re
import sys
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
OUT_DIR = os.path.join(HERE, 'police')

DATE_RE = re.compile(r'^(\d{1,2})月(\d{1,2})日\s*[\(（][月火水木金土日祝・]+[\)）]$')
PLACE_RE = re.compile(r'^(.+?[市町村](?:.+?区)?)内$')


class KahanError(ValueError):
    pass


def read_pdf(path):
    """PDF の 1 ページ目の横線 [(x, y, 幅)] と字 [(x, y, 文字)]。"""
    import logging

    from pypdf import PdfReader
    from pypdf.generic import ContentStream

    logging.getLogger('pypdf').setLevel(logging.ERROR)   # 「wrong pointing object」は読み取りに関係しない
    r = PdfReader(path)
    if len(r.pages) != 1:
        raise KahanError('ページが %d 枚（1 枚の形しか読めない）' % len(r.pages))
    page = r.pages[0]
    # 横線: 塗りの細長い四角（re → f / f*）
    lines, pend, tms, in_bt = [], [], [], False
    for args, op in ContentStream(page.get_contents(), r).operations:
        if op == b're':
            pend.append([float(a) for a in args])
        elif op in (b'f', b'f*', b'F'):
            for x, y, w, h in pend:
                if w < 0:
                    x, w = x + w, -w
                if h < 0:
                    y, h = y + h, -h
                if w > 20 and h < 2:
                    lines.append((x, y + h / 2, w))
            pend = []
        elif op == b'n':
            pend = []
        elif op == b'BT':
            in_bt, first = True, None
        elif op == b'Tm' and in_bt and first is None:
            first = (float(args[4]), float(args[5]))
        elif op == b'ET':
            tms.append(first)
            in_bt = False
    # 字: 文字はフォントの解読が要るので pypdf に任せ、位置は BT ごとの Tm と順に合わせる
    frags = []

    def visit(text, cm, tm, font, size):
        if text.strip():
            frags.append((tm[4] * cm[0] + tm[5] * cm[2] + cm[4], tm[4] * cm[1] + tm[5] * cm[3] + cm[5], text))

    page.extract_text(visitor_text=visit)
    if len(frags) != len(tms) or any(t is None for t in tms):
        raise KahanError('字のかたまりの数が合わない（字 %d・BT %d）' % (len(frags), len(tms)))
    texts = []
    for (fx, fy, text), (x, y) in zip(frags, tms):
        if (fx, fy) != (0, 0) and (abs(fx - x) > 1 or abs(fy - y) > 1):
            raise KahanError('字の位置が合わない: %r (%.1f, %.1f) と (%.1f, %.1f)' % (text, fx, fy, x, y))
        texts.append((x, y, text.strip()))
    return lines, texts


def norm(s):
    """全角の英数字・空白を半角に（「国道１９号」→「国道19号」）。"""
    return unicodedata.normalize('NFKC', s).strip()


def parse(lines, texts, year):
    """罫線と字 → [(日付 'YYYY-MM-DD', 場所, 路線)]。"""
    if not lines:
        raise KahanError('表の罫線が無い')
    left = min(x for x, _, _ in lines)
    width = max(w for _, _, w in lines)
    full = sorted({round(y, 1) for x, y, w in lines if x < left + 3 and w > width * 0.9}, reverse=True)
    inner = [(x, y) for x, y, w in lines if not (x < left + 3 and w > width * 0.9)]
    if len(full) < 3:
        raise KahanError('日付の組の境目の線が少ない（%d 本）' % len(full))
    split_x = min((x for x, _ in inner), default=None)   # 場所の列の左端
    rows, used = [], set()
    for top, bottom in zip(full, full[1:]):
        band = [(i, t) for i, t in enumerate(texts) if bottom < t[1] < top]
        dates = [(i, t) for i, t in band if DATE_RE.match(norm(t[2]))]
        if not dates:
            continue   # 見出しの組
        if len(dates) != 1:
            raise KahanError('1 つの組に日付が %d 個: %s' % (len(dates), [t[2] for _, t in dates]))
        di, (dx, _, dtext) = dates[0]
        m = DATE_RE.match(norm(dtext))
        month, day = int(m.group(1)), int(m.group(2))
        places = sorted([(i, t) for i, t in band if i != di and (split_x is None or t[0] > split_x)], key=lambda a: -a[1][1])
        if not places:
            raise KahanError('%s に場所が無い' % dtext)
        for i, (_, _, text) in places:
            used.add(i)
            parts = norm(text).split(' ', 1)
            place = parts[0]
            route = parts[1].strip() if len(parts) > 1 else ''
            if not PLACE_RE.match(place):
                raise KahanError('場所の形が違う: %r（%s）' % (text, dtext))
            rows.append(('%04d-%02d-%02d' % (year, month, day), place, route))
        used.add(di)
    # 表の外に場所のような字が残っていないか（読み落とし）
    for i, (_, _, text) in enumerate(texts):
        if i not in used and (PLACE_RE.match(norm(text).split(' ')[0]) or DATE_RE.match(norm(text))):
            raise KahanError('表の組に入らない字: %r' % text)
    if not rows:
        raise KahanError('予定が 1 件も読めない')
    days = [r[0] for r in rows]
    if days != sorted(days):
        raise KahanError('日付が並んでいない')
    if len({d[:7] for d in days}) != 1:
        raise KahanError('月が 1 つでない: %s' % sorted({d[:7] for d in days}))
    return rows


def year_from_name(path):
    m = re.search(r'R(\d+)\.(\d+)', os.path.basename(path))
    return 2018 + int(m.group(1)) if m else None


def check_cities(rows, towns_path):
    """場所の市区町村が住所の索引にあるか（build_police.py と同じ読み方）。"""
    sys.path.insert(0, HERE)
    import build_police as P

    T = P.Towns(towns_path)
    bad = [p for _, p, _ in rows if not P.city_of(T, re.sub(r'内$', '', p))]
    if bad:
        raise KahanError('住所の索引に無い市区町村: %s' % sorted(set(bad)))


def main():
    ap = argparse.ArgumentParser(description='可搬式オービス実施予定の PDF を表にする')
    ap.add_argument('pdf')
    ap.add_argument('--year', type=int)
    ap.add_argument('--towns', default=os.path.join(HERE, '..', 'web', 'public', 'data', 'address', 'towns.json'))
    ap.add_argument('--out-dir', default=OUT_DIR)
    ap.add_argument('--force', action='store_true', help='同じ月の表が違う中身であっても書き換える')
    a = ap.parse_args()
    year = a.year or year_from_name(a.pdf)
    if not year:
        sys.exit('年が決まらない（ファイル名に R8.12 のような印が無い）。--year を付けてください')
    try:
        rows = parse(*read_pdf(a.pdf), year)
        if os.path.exists(a.towns):
            check_cities(rows, a.towns)
        else:
            print('注意: 住所の索引 %s が無いので市区町村の確かめを省いた' % a.towns)
    except KahanError as e:
        sys.exit('読めませんでした: %s' % e)
    out = os.path.join(a.out_dir, '可搬式_%s.csv' % rows[0][0][:7])
    new = [['実施予定日', '場所', '路線']] + [list(r) for r in rows]
    if os.path.exists(out):
        with open(out, encoding='utf-8') as f:
            old = list(csv.reader(f))
        if old == new:
            print('同じ中身の表がすでにある: %s（%d 件）' % (out, len(rows)))
            return
        if not a.force:
            sys.exit('中身の違う表がすでにある: %s（書き換えるなら --force）' % out)
    with open(out, 'w', encoding='utf-8', newline='') as f:
        csv.writer(f, lineterminator='\n').writerows(new)
    days = sorted({r[0] for r in rows})
    print('書いた: %s（%d 件・%d 日・%s〜%s・路線つき %d 件）' % (
        out, len(rows), len(days), days[0], days[-1], sum(1 for r in rows if r[2])))


if __name__ == '__main__':
    main()
