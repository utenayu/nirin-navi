// 公開の前に、公開先にある今の版のデータを dist/data/<前の版>/ へ取り寄せて残す（月 1 回の自動更新で使う）。
// 開いたままのアプリ（前の版のデータを使っている）が、まだ見ていない場所のファイルを取りに来ても 404 にならないように、
// 1 か月は前の版も置いておく。前の版が新しい版と同じなら何もしない。
// 使い方: node scripts/keep_previous.mjs <公開先の URL> [dist のフォルダ]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const site = (process.argv[2] || '').replace(/\/?$/, '/');
const dist = path.resolve(process.argv[3] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist'));
if (!/^https:\/\//.test(site)) {
  console.error('公開先の URL（https://…）を渡してください');
  process.exit(2);
}
const UA = { 'User-Agent': 'go2-release/1' };
const mine = JSON.parse(fs.readFileSync(path.join(dist, 'data', 'current.json'), 'utf8'));

async function get(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: UA });
      if (r.ok) return r;
      last = new Error(`${r.status} ${url}`);
      if (r.status === 404) break;
    } catch (e) {
      last = e;
    }
    await new Promise((res) => setTimeout(res, 2000 * (i + 1)));
  }
  throw last;
}

let live;
try {
  live = await (await get(new URL('data/current.json', site))).json();
} catch (e) {
  // 初めての公開（current.json がまだ無い）など。前の版は残さずに続ける
  console.log(`公開先の current.json を読めないので、前の版は残しません（${e.message}）`);
  process.exit(0);
}
if (live.version === mine.version) {
  console.log(`公開先の版 ${live.version} は新しい版と同じなので、そのまま`);
  process.exit(0);
}
const dir = path.join(dist, 'data', live.version);
let bytes = 0;
for (const [rel, size] of live.files) {
  const out = path.join(dir, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const buf = Buffer.from(await (await get(new URL(`data/${live.version}/${rel}`, site))).arrayBuffer());
  if (buf.length !== size) throw new Error(`${rel} の大きさが違う（${buf.length} / ${size}）`);
  fs.writeFileSync(out + '.part', buf);
  fs.renameSync(out + '.part', out);
  bytes += size;
}
console.log(`前の版 ${live.version}（${live.label}）を残す: ${live.files.length} 個・${(bytes / 1e6).toFixed(1)} MB`);
