# -*- coding: utf-8 -*-
"""国土交通省「位置参照情報」の街区レベルと大字・町丁目レベルの zip を取り寄せる。

取り寄せ先: https://nlftp.mlit.go.jp/isj/dls/data/{版}/{県コード}000-{版}.zip
  版は毎年変わる（令和 7 年度: 街区 24.0a・大字町丁目 19.0b。2026-12-10 にダウンロード画面で確認）。
  新しい版は https://nlftp.mlit.go.jp/isj_news.html に出る。
.part に保存し、zip が壊れていないことと CSV が 1 個入っていることを確かめてから名前を変える。

実行: python pipeline/fetch_address.py 23 24.0a 19.0b data/address
"""
import os
import sys
import time
import urllib.request
import zipfile

URL = 'https://nlftp.mlit.go.jp/isj/dls/data/{v}/{p}000-{v}.zip'
UA = 'opendata-fetch/1.0'


def fetch(url, dest, tries=4):
    part = dest + '.part'
    last = None
    for i in range(tries):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA})
            with urllib.request.urlopen(req, timeout=120) as r, open(part, 'wb') as f:
                while True:
                    b = r.read(1 << 20)
                    if not b:
                        break
                    f.write(b)
            with zipfile.ZipFile(part) as z:
                bad = z.testzip()
                if bad:
                    raise ValueError(f'壊れたファイル: {bad}')
                csvs = [n for n in z.namelist() if n.lower().endswith('.csv')]
                if len(csvs) != 1:
                    raise ValueError(f'CSV が 1 個でない: {csvs}')
            os.replace(part, dest)
            return
        except Exception as e:   # noqa: BLE001  やり直す（最後に最初の理由を出す）
            last = last or e
            print(f'  取り寄せ失敗（{i + 1} 回目）: {e}', flush=True)
            if os.path.exists(part):
                os.remove(part)
            time.sleep(5 * (i + 1))
    raise RuntimeError(f'{url} を取り寄せられませんでした: {last}')


def main(argv=None):
    argv = sys.argv[1:] if argv is None else argv
    if len(argv) != 4:
        print(__doc__)
        return 2
    pref, v_gaiku, v_oaza, out = argv
    os.makedirs(out, exist_ok=True)
    for v in (v_gaiku, v_oaza):
        url = URL.format(v=v, p=pref)
        dest = os.path.join(out, f'{pref}000-{v}.zip')
        fetch(url, dest)
        print(f'{url} → {dest}（{os.path.getsize(dest) / 1e6:.1f} MB）', flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
