# 二輪ナビ（nirin-navi）

バイク・原付向けの Web ナビ（PWA）です。サーバーを持たず、静的ファイルの配信とスマホの中の処理だけで動かします（費用ゼロ）。

- 地図: OpenStreetMap から Planetiler（Protomaps basemaps）で作った PMTiles を、20 MiB 以下の区画ファイルに分けて配る
- 経路探索: スマホの中（Web Worker）で行う。道路網は OSM から作ったバイナリ（`pipeline/build_graph.py`）
- 規制: JARTIC「交通規制情報」オープンデータを OSM の道路に照合して使う
- 配信: Cloudflare Pages（無料プラン）。データは GitHub Actions で作る

いまは**段階 0（実測）**です。対象は愛知県で、のちに東海 3 県（愛知・岐阜・三重）へ広げます。設計と決めたことは [docs/設計.md](docs/設計.md) にまとめています。

## 出典・ライセンス

- 地図データ: © OpenStreetMap contributors（[ODbL](https://opendatacommons.org/licenses/odbl/)）。このリポジトリが作る地図と道路網は OSM の派生データベースで、ODbL に従います
- 交通規制: 出典：「交通規制情報」（公益財団法人日本道路交通情報センター）（https://www.jartic.or.jp/service/opendata/）を加工して作成
- 地図の作成: [Protomaps basemaps](https://github.com/protomaps/basemaps)（コード BSD-3-Clause、地図のデザイン CC0）、[Planetiler](https://github.com/onthegomap/planetiler)
- 地図の字体と記号画像: [protomaps/basemaps-assets](https://github.com/protomaps/basemaps-assets)（commit 028c18f）を `web/public/basemaps-assets` に同梱。字体 Noto Sans は [SIL Open Font License](web/public/basemaps-assets/fonts/OFL.txt)、記号画像は MIT ライセンスの [tangrams/icons](https://github.com/tangrams/icons/blob/master/LICENSE.md) に由来（許諾文: [web/public/basemaps-assets/sprites/LICENSE-tangrams-icons.md](web/public/basemaps-assets/sprites/LICENSE-tangrams-icons.md)）
- 画面: [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js)（BSD-3-Clause）、[PMTiles](https://github.com/protomaps/PMTiles)（BSD-3-Clause）、React（MIT）
- 規制データは実際の規制と一致しないことがあります。走行中は必ず道路の標識・標示に従ってください

## 手元の準備（データ作成の台本と試験）

```bash
/usr/bin/python3 -m venv .venv
.venv/bin/pip install -r pipeline/requirements.txt
.venv/bin/python -m unittest discover -s tests -v
```

## データを作る

GitHub の Actions で「地図と道路網を作る」を手動で実行します（`.github/workflows/build-data.yml`）。成果物（区画ファイル・道路網）は実行結果の Artifacts から取得できます。
