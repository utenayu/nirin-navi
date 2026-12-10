#!/bin/bash
# Geofabrik から地方の .osm.pbf を取り寄せる（.part に書き、md5 が合えば本来の名前にする。切れたら続きから 5 回まで）
# 使い方: bash pipeline/fetch_osm.sh asia/japan/chubu 出力フォルダ
set -euo pipefail
REGION="$1"          # 例: asia/japan/chubu
OUT="$2"
NAME="$(basename "$REGION")"
B="https://download.geofabrik.de/$REGION"
mkdir -p "$OUT"
cd "$OUT"
curl -fsSL -A 'nirin-navi-build/0.1' -o "$NAME.md5" "$B/$NAME-latest.osm.pbf.md5"
ok=0
for i in 1 2 3 4 5; do
  if curl -fsSL -A 'nirin-navi-build/0.1' -C - -o "$NAME.osm.pbf.part" "$B/$NAME-latest.osm.pbf"; then
    ok=1
    break
  fi
  echo "途中で切れた（$i 回目）。続きから取り直す"
  sleep 10
done
if [ "$ok" != 1 ]; then
  echo "取り寄せに失敗"
  exit 1
fi
want="$(cut -d' ' -f1 "$NAME.md5")"
got="$( (md5sum "$NAME.osm.pbf.part" 2>/dev/null || md5 -r "$NAME.osm.pbf.part") | cut -d' ' -f1)"
if [ "$want" != "$got" ]; then
  echo "md5 不一致 want=$want got=$got"
  exit 1
fi
mv "$NAME.osm.pbf.part" "$NAME.osm.pbf"
ls -l "$NAME.osm.pbf"
echo "md5 一致"
