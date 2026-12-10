# Go2（ゴーツー）— 二輪車のためのカーナビ（nirin-navi）

バイク・原付向けの Web ナビ（PWA）です。サーバーを持たず、静的ファイルの配信とスマホの中の処理だけで動かします（費用ゼロ）。

- 地図: OpenStreetMap から Planetiler（Protomaps basemaps）で作った PMTiles（z14 まで）を、8 MiB 以下の区画ファイルに分けて配る
- 経路探索: スマホの中で行う。道路網は OSM から作ったバイナリ（`pipeline/build_graph.py`）。高速道路・その他の有料道路は使う・使わないを選べる。原付一種は二段階右折の交差点での右折を避ける
- 案内: 曲がる地点の矢印と音声（手前の予告と直前）。経路から外れたら今の位置から探し直す。案内中に「案内終了」で取り消せる。出発前は複数の経路から選べる。OSM の右左折禁止を守る
- 地図: コンビニ・ガソリンスタンド・バイク駐車場（OSM に登録のあるもの）を目立つ印で出す。拡大すると信号機の印も出る。開くと現在地へ寄る
- 信号: 曲がる交差点に信号があれば「300メートル先、2つ目の信号を右です」と数えて言う（OSM の信号機。1〜3 個目のときだけ）
- 車線: 片側 2 車線以上の道や進行方向別の車線がある交差点では、予告に「右の車線へ」「早めに右の車線へ」を足す（JARTIC の車両通行帯・進行方向別通行区分。原付一種の二段階右折では言わない）
- 取締り: 速度取締機（OSM の highway=speed_camera）の印と前方の知らせ。愛知県警察の「速度取締指針」の重点路線と「可搬式オービス実施予定」の場所を地図に出し、入ったときに音声とマークで知らせる（可搬式は毎月、県警の PDF をブラウザで保存して `pipeline/police_kahan.py` で表にする。下の「可搬式オービスの予定を足す（毎月）」）
- 電波が無くても動く: 設定で地域のデータ（約 170 MB）を端末に保存できる。アプリの新しい版は知らせて、更新ボタンで切り替える。データは毎月自動で作り直して公開する
- 規制: JARTIC「交通規制情報」オープンデータを OSM の道路に照合して使う（一時停止・制限速度・一方通行・通行止め・二段階右折の警告と音声）
- 目的地: 地図の長押し、施設の名前（OSM から作った索引）、住所（国土交通省「位置参照情報」から作った索引）で探す。どれも端末の中で探し、外部の検索サービスは使わない
- 経由地・保存: 経由地を 5 か所まで足して順に通る。場所と、経由地つきのルートを端末に保存して呼び出せる（端末の中だけ）
- アプリを教える: 設定の「QRでアプリを教える」で、相手のスマホのカメラに読み取ってもらう
- 配信: Cloudflare Workers の静的配信（無料プラン）。データは GitHub Actions で作る

いまは**段階 3（経路探索と案内）**を作っています。対象は愛知県で、のちに東海 3 県（愛知・岐阜・三重）へ広げます。設計と決めたことは [docs/設計.md](docs/設計.md) にまとめています。

## 出典・ライセンス

- 地図データ: © OpenStreetMap contributors（[ODbL](https://opendatacommons.org/licenses/odbl/)）。このリポジトリが作る地図と道路網は OSM の派生データベースで、ODbL に従います
- 交通規制: 出典：「交通規制情報」（公益財団法人日本道路交通情報センター）（https://www.jartic.or.jp/service/opendata/）を加工して作成
- 住所: 出典：位置参照情報ダウンロードサービス（国土交通省）（https://nlftp.mlit.go.jp/isj/）。「位置参照情報ダウンロードサービス」（国土交通省）をもとに加工して作成（[公共データ利用規約 第1.0版](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0)）
- 取締り: 愛知県警察「速度取締指針」（各警察署・高速道路交通警察隊、令和8年）・「可搬式オービス実施予定」を加工して作成（https://www.pref.aichi.jp/police/koutsu/ko-shidou/sokudokanri-sho.html 。転載の条件は未確認）。記載の場所・時間帯以外でも取締りは行われます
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

## 可搬式オービスの予定を足す（毎月）

県警のサイトは機械の取得を断るので、PDF の取得だけは手で行います。

1. [県警の速度取締りのページ](https://www.pref.aichi.jp/police/koutsu/ko-shidou/sokudokanri-sho.html)から翌月の「可搬式オービス実施予定」の PDF をブラウザで保存し、`data/police/` に置く（Git に入れない）
2. `.venv/bin/python pipeline/police_kahan.py data/police/R8.12kahanshiki.pdf`（ファイル名は保存した PDF）。表の罫線で日付ごとに分けて `pipeline/police/可搬式_YYYY-MM.csv` を書く。形が違う・住所の索引に無い市区町村があれば書かずに止まる
3. 表をコミットして送り、自動更新を公開ありで動かす（`gh workflow run build-data.yml -f deploy=true`）

## データを作る

GitHub の Actions で「地図と道路網を作る」を手動で実行します（`.github/workflows/build-data.yml`）。成果物（区画ファイル・道路網）は実行結果の Artifacts から取得できます。
