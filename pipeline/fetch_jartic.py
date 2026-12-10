# -*- coding: utf-8 -*-
"""JARTIC の公開データ一覧から、都道府県の「交通規制情報」（typeD）の最新の ZIP を取り寄せる。

使い方: python pipeline/fetch_jartic.py aichi 出力フォルダ
出力: 出力フォルダ/typeD_aichi.zip と 出力フォルダ/typeD_aichi.json（対象月・公開日・元の URL）
取り寄せは「名前.part」に書き、ZIP の中に CSV が 1 個あることを確かめてから本来の名前にする。
"""
import json
import os
import sys
import urllib.request
import zipfile

BASE = 'https://www.jartic.or.jp/d/opendata'
UA = 'opendata-fetch/1.0'   # 個人やリポジトリの情報は入れない


def get(url, path=None):
    req = urllib.request.Request(url, headers={'User-Agent': UA})
    with urllib.request.urlopen(req, timeout=120) as r:
        if r.status != 200:
            raise RuntimeError('%s: HTTP %d' % (url, r.status))
        if path is None:
            return r.read()
        with open(path, 'wb') as f:
            while True:
                b = r.read(1 << 20)
                if not b:
                    break
                f.write(b)
    return None


def main(argv=None):
    argv = argv or sys.argv[1:]
    if len(argv) != 2:
        print(__doc__)
        return 2
    pref, out = argv
    os.makedirs(out, exist_ok=True)
    listing = json.loads(get(BASE + '/opendata.json').decode('utf-8-sig'))
    typed = [d for d in listing if d.get('type') == 'typeD']
    if len(typed) != 1:
        raise RuntimeError('一覧に typeD が 1 個でない: %r' % [d.get('type') for d in listing])
    d = typed[0]
    want = '/typeD_%s.zip' % pref
    links = [t['link'] for t in d['targetList'] if t.get('link', '').endswith(want)]
    if len(links) != 1:
        raise RuntimeError('一覧に %s が 1 個でない: %r' % (want, links))
    url = BASE + links[0]
    name = 'typeD_%s.zip' % pref
    part = os.path.join(out, name + '.part')
    get(url, part)
    with zipfile.ZipFile(part) as zf:
        csvs = [n for n in zf.namelist() if n.lower().endswith('.csv')]
        if len(csvs) != 1:
            raise RuntimeError('ZIP の中の CSV が 1 個でない: %r' % csvs)
        bad = zf.testzip()
        if bad:
            raise RuntimeError('ZIP が壊れている: %s' % bad)
    os.replace(part, os.path.join(out, name))
    info = {'url': url, 'targetMonth': d.get('targetMonth'), 'releaseDay': d.get('releaseDay'),
            'csv': csvs[0], 'bytes': os.path.getsize(os.path.join(out, name))}
    with open(os.path.join(out, 'typeD_%s.json' % pref), 'w', encoding='utf-8') as f:
        json.dump(info, f, ensure_ascii=False, indent=1)
    print('JARTIC %s: %s（%s 公開・%.1f MB）%s' % (pref, info['targetMonth'], info['releaseDay'], info['bytes'] / 1e6, url))
    return 0


if __name__ == '__main__':
    sys.exit(main())
