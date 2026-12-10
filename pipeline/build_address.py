# -*- coding: utf-8 -*-
"""住所の索引を作る（国土交通省「位置参照情報」から）。

入力: 街区レベルの zip（例 23000-24.0a.zip）と大字・町丁目レベルの zip（例 23000-19.0b.zip）。どちらも中の CSV は Shift-JIS。
出力（out_dir）:
  towns.json    … 市区町村と町字の一覧（最初に読む小さい索引）
                  {"version", "source", "cities": [[コード, 名前, 経度e5, 緯度e5, 街区の数]], "towns": [[市の番号, 町字, 経度e5, 緯度e5]]}
  c/{コード}.json … 市区町村ごとの街区（探すときにその市の分だけ取り寄せる）
                  {"t": {町字: [[街区符号・地番, 経度e5, 緯度e5], ...]}}
座標は 1e-5 度（約 1 m）の整数。町字は「大字・丁目名」に小字・通称名があれば空白を挟んで足したもの。
使う行: 街区は代表フラグ 1 の行だけ（同じ街区の重複を除く）。

利用条件: 公共データ利用規約（第1.0版）。出典と「加工して作成」を表示する（README・画面の出典）。
実行: .venv/bin/python pipeline/build_address.py 街区.zip 大字.zip 出力フォルダ
"""
import csv
import io
import json
import os
import sys
import zipfile

SOURCE = '位置参照情報ダウンロードサービス（国土交通省）（https://nlftp.mlit.go.jp/isj/）'


def read_csv(zip_path):
    """zip の中の CSV（1 個）を辞書の並びで返す。"""
    with zipfile.ZipFile(zip_path) as z:
        names = [n for n in z.namelist() if n.lower().endswith('.csv')]
        if len(names) != 1:
            raise ValueError(f'{zip_path}: CSV が 1 個でない: {names}')
        with z.open(names[0]) as f:
            yield from csv.DictReader(io.TextIOWrapper(f, encoding='cp932', newline=''))


def e5(v):
    return int(round(float(v) * 1e5))


def num_key(s):
    """街区符号・地番を数の順に並べる鍵（'12' < '100'、'3-2' は 3 の後）。"""
    out = []
    for part in s.replace('－', '-').split('-'):
        out.append((0, int(part), '') if part.isdigit() else (1, 0, part))
    return out


def build(gaiku_zip, oaza_zip):
    city_code = {}   # 市区町村名 → コード
    towns = {}       # (市区町村名, 町字) → [経度e5, 緯度e5]
    for r in read_csv(oaza_zip):
        city_code.setdefault(r['市区町村名'], r['市区町村コード'])
        towns[(r['市区町村名'], r['大字町丁目名'])] = [e5(r['経度']), e5(r['緯度'])]

    blocks = {}      # 市区町村名 → 町字 → {街区: [経度e5, 緯度e5]}
    sums = {}        # (市区町村名, 町字) → [経度の和, 緯度の和, 数]（大字データに無い町字の代表点）
    for r in read_csv(gaiku_zip):
        if r['代表フラグ'] != '1':
            continue
        city = r['市区町村名']
        town = r['大字・丁目名'] + (' ' + r['小字・通称名'] if r['小字・通称名'] else '')
        lon, lat = e5(r['経度']), e5(r['緯度'])
        blocks.setdefault(city, {}).setdefault(town, {})[r['街区符号・地番']] = [lon, lat]
        s = sums.setdefault((city, town), [0, 0, 0])
        s[0] += lon
        s[1] += lat
        s[2] += 1
    for key, (sx, sy, n) in sums.items():
        towns.setdefault(key, [round(sx / n), round(sy / n)])

    names = sorted({c for c, _ in towns}, key=lambda c: (city_code.get(c, '99999'), c))
    for i, c in enumerate(names):
        if c not in city_code:          # 大字データに無い市（念のため）は仮のコード
            city_code[c] = f'x{i:04d}'
    idx = {c: i for i, c in enumerate(names)}
    cities = []
    for c in names:
        pts = [v for (cc, _), v in towns.items() if cc == c]
        lon = round(sum(p[0] for p in pts) / len(pts))
        lat = round(sum(p[1] for p in pts) / len(pts))
        n = sum(len(b) for b in blocks.get(c, {}).values())
        cities.append([city_code[c], c, lon, lat, n])
    town_list = [[idx[c], t, v[0], v[1]] for (c, t), v in sorted(towns.items(), key=lambda kv: (idx[kv[0][0]], kv[0][1]))]

    per_city = {}
    for c, tmap in blocks.items():
        per_city[city_code[c]] = {
            't': {t: [[k, *v] for k, v in sorted(bm.items(), key=lambda kv: num_key(kv[0]))] for t, bm in sorted(tmap.items())}
        }
    return cities, town_list, per_city


def write(out_dir, version, cities, town_list, per_city):
    os.makedirs(os.path.join(out_dir, 'c'), exist_ok=True)
    dump = lambda o: json.dumps(o, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(out_dir, 'towns.json'), 'w', encoding='utf-8') as f:
        f.write(dump({'version': version, 'source': SOURCE, 'cities': cities, 'towns': town_list}))
    total = 0
    for code, body in per_city.items():
        p = os.path.join(out_dir, 'c', f'{code}.json')
        with open(p, 'w', encoding='utf-8') as f:
            f.write(dump(body))
        total += os.path.getsize(p)
    return total


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 3:
        print(__doc__)
        return 2
    gaiku_zip, oaza_zip, out_dir = argv
    cities, town_list, per_city = build(gaiku_zip, oaza_zip)
    version = os.path.basename(gaiku_zip).replace('.zip', '') + '+' + os.path.basename(oaza_zip).replace('.zip', '')
    total = write(out_dir, version, cities, town_list, per_city)
    nb = sum(c[4] for c in cities)
    print(f'市区町村 {len(cities)}・町字 {len(town_list)}・街区 {nb}・towns.json '
          f'{os.path.getsize(os.path.join(out_dir, "towns.json")) / 1e6:.2f} MB・市ごと計 {total / 1e6:.1f} MB')
    return 0


if __name__ == '__main__':
    sys.exit(main())
