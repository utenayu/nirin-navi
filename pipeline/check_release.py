# -*- coding: utf-8 -*-
"""公開する前にデータを確かめる（月 1 回の自動更新で、壊れたデータを出さないため）。

確かめること:
- そろっているべきファイルがある（地図の目録・道路網・規制・住所・名前・コンビニとガソリンスタンド）
- 道路網と一緒に使う表（segments.json・twostep.json・turns.json）が、同じ道路網の指紋（graph_core_sha256）を持つ
- 件数が前の版から大きく減っていない（--prev に前の版の current.json の一覧があれば、ファイルごとの大きさを比べる）

実行: python pipeline/check_release.py web/public/data [--prev 前の current.json]
問題があれば理由を出して 1 で終わる。
"""
import argparse
import json
import os
import sys

NEED = [
    'tiles/manifest.json', 'graph/graph.json', 'graph/turns.json', 'alerts/manifest.json', 'alerts/segments.json',
    'alerts/twostep.json', 'alerts/jartic_source.json', 'address/towns.json', 'names/names.json', 'pois/pois.json', 'graph/motorway.json',
    'police/police.json', 'pois/signals.json', 'alerts/lanes.json',
]
# 前の版より小さくなってよい割合（これより減ったら止める）
SHRINK = 0.8


def load(root, rel):
    with open(os.path.join(root, rel), encoding='utf-8') as f:
        return json.load(f)


def check(root, prev=None):
    problems = []
    for rel in NEED:
        if not os.path.isfile(os.path.join(root, rel)):
            problems.append('ファイルが無い: ' + rel)
    if problems:
        return problems
    g = load(root, 'graph/graph.json')
    core = g['files']['core']['sha256_gz']
    for rel in ('alerts/segments.json', 'alerts/twostep.json', 'alerts/lanes.json', 'graph/turns.json', 'graph/motorway.json'):
        sha = load(root, rel).get('source', {}).get('graph_core_sha256')
        if sha != core:
            problems.append('%s の道路網の指紋が違う（%s / 道路網 %s）' % (rel, sha, core))
    for part in ('core', 'shape'):
        for name in g['files'][part]['parts']:
            if not os.path.isfile(os.path.join(root, 'graph', name)):
                problems.append('道路網のファイルが無い: ' + name)
    counts = {
        '道路網の節点': g.get('nodes', 0),
        '右左折禁止': len(load(root, 'graph/turns.json')['turns']),
        '名前': len(load(root, 'names/names.json')['items']),
        'コンビニ・ガソリンスタンド': len(load(root, 'pois/pois.json')['items']),
        '取締りの対象': len(load(root, 'police/police.json')['items']),
        '信号機': len(load(root, 'pois/signals.json')['signals']) // 2,
        '住所の町字': len(load(root, 'address/towns.json')['towns']),
    }
    for k, v in counts.items():
        if not v:
            problems.append('%s が 0 件' % k)
    if prev:
        old = {f: b for f, b in prev['files']}
        for name in ('graph/graph.bin.gz.000', 'names/names.json', 'address/towns.json', 'alerts/segments.json', 'pois/pois.json',
                     'pois/signals.json'):
            p = os.path.join(root, name)
            if name in old and os.path.isfile(p) and os.path.getsize(p) < old[name] * SHRINK:
                problems.append('%s が前の版より大きく減った（%d → %d バイト）' % (name, old[name], os.path.getsize(p)))
    print('件数: ' + '・'.join('%s %d' % kv for kv in counts.items()))
    return problems


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('root')
    ap.add_argument('--prev', default=None, help='前の版の current.json')
    a = ap.parse_args(argv)
    prev = None
    if a.prev and os.path.isfile(a.prev):
        try:
            with open(a.prev, encoding='utf-8') as f:
                prev = json.load(f)
        except ValueError:
            print('前の版の一覧を読めないので、大きさは比べません')
    problems = check(a.root, prev)
    for p in problems:
        print('問題: ' + p)
    print('公開してよい' if not problems else '公開しない（問題 %d 件）' % len(problems))
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main())
