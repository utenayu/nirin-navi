// wrangler deploy の前に走る見張り（wrangler.jsonc の build.command）。次のときは公開を止める。
//   1. dist のデータの版が公開中と違うのに、GO2_NEW_DATA=1 が付いていない。データを替えるのは毎月の自動更新
//      （.github/workflows/build-data.yml が付ける）だけ。手元から公開して、自動更新が出した新しい版を古い版に
//      戻すのを防ぐ（2026-12-11 に一度戻してしまった）。current.json の built は組み立てた時刻でデータを作った
//      時刻ではないので、時刻では比べない（手元で古いデータを組み立て直すと新しく見える）。
//   2. GO2_NEW_DATA=1 でも、公開中の版が dist/data/<前の版>/ に無い（開いたままのアプリが 404 になる。
//      先に node scripts/keep_previous.mjs <公開先> dist を走らせる）
// 公開先に届かないときは警告だけ出して通す（公開そのものも届かないはずなので）。
// 使い方: node scripts/deploy_guard.mjs [公開先の URL] [dist のフォルダ]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = (process.argv[2] || 'https://nirin-navi.instant-talk.workers.dev/').replace(/\/?$/, '/');
const dist = path.resolve(process.argv[3] || path.join(here, '..', 'dist'));

const stop = (msg) => {
  console.error(`公開を止めました: ${msg}`);
  process.exit(1);
};

const curPath = path.join(dist, 'data', 'current.json');
if (!fs.existsSync(curPath)) stop(`${curPath} がありません（npm run build を先に）`);
const mine = JSON.parse(fs.readFileSync(curPath, 'utf8'));

let live = null;
try {
  const r = await fetch(`${site}data/current.json`, {
    headers: { 'User-Agent': 'go2-release/1' },
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  });
  if (r.ok) live = await r.json();
  else console.warn(`警告: 公開中のデータの一覧が読めません（${r.status}）。見張りを飛ばします`);
} catch (e) {
  console.warn(`警告: 公開先に届きません（${e.message}）。見張りを飛ばします`);
}

if (live) {
  if (mine.version === live.version) {
    console.log(`データは公開中と同じ版 ${mine.version}`);
  } else {
    if (process.env.GO2_NEW_DATA !== '1') {
      stop(
        `手元のデータ ${mine.version} は公開中の ${live.version} と違う。手元からはアプリだけを公開する: ` +
          `公開中と同じデータ（毎月の自動更新の成果物 gh run download <実行の番号> -n data-<番号>）を web/public/data に入れて組み立て直す。` +
          `新しいデータを出すのは毎月の自動更新（GO2_NEW_DATA=1）`,
      );
    }
    const prevDir = path.join(dist, 'data', live.version);
    if (!fs.existsSync(path.join(prevDir, 'graph'))) {
      stop(`データの版が ${live.version} → ${mine.version} に変わるのに、前の版が ${prevDir} にありません（node scripts/keep_previous.mjs ${site} dist を先に）`);
    }
    console.log(`データの版 ${live.version} → ${mine.version}（前の版も残す）`);
  }
}
