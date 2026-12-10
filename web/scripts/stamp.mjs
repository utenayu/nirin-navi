// 組み立て（vite build）の後に走らせる。dist/ に次を書く。
// - data/<データの版>/…: public/data から写った地図・道路網などを、版ごとのフォルダへ移す（同じ URL の中身が変わらないので、
//   端末は一度保存した物をそのまま使える。月 1 回の更新では新しい版のフォルダになる）
// - data/current.json: 今の版・説明・ファイルの一覧と大きさ（端末の「保存する」はこの一覧を取り寄せる）
// - version.json: アプリの版（画面の「設定」に出す）
// - sw.js: サービスワーカー（sw/sw.template.js にアプリの版と先に保存するファイルの一覧を入れたもの）
// 使い方: node scripts/stamp.mjs [dist のフォルダ]（package.json の build から呼ぶ）
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] || path.join(here, '..', 'dist'));
const template = fs.readFileSync(path.join(here, '..', 'sw', 'sw.template.js'), 'utf8');

function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(dir, r));
    else out.push(r);
  }
  return out.sort();
}
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// ---- データ ----
const dataDir = path.join(dist, 'data');
let data = null;
if (fs.existsSync(dataDir) && !fs.existsSync(path.join(dataDir, 'current.json'))) {
  const files = walk(dataDir);
  if (files.length) {
    const h = createHash('sha256');
    const list = [];
    for (const f of files) {
      const p = path.join(dataDir, f);
      const bytes = fs.statSync(p).size;
      h.update(`${f}\n${bytes}\n${sha(p)}\n`);
      list.push([f, bytes]);
    }
    const version = h.digest('hex').slice(0, 12);
    let label = '';
    try {
      const src = JSON.parse(fs.readFileSync(path.join(dataDir, 'alerts', 'jartic_source.json'), 'utf8'));
      label = `交通規制 ${src.targetMonth ?? ''}`.trim();
    } catch {
      // 説明が無くても版は付ける
    }
    const tmp = path.join(dist, `data.${version}.tmp`);
    fs.renameSync(dataDir, tmp);
    fs.mkdirSync(dataDir);
    fs.renameSync(tmp, path.join(dataDir, version));
    const bytes = list.reduce((s, [, b]) => s + b, 0);
    data = { version, label, bytes, built: new Date().toISOString(), files: list };
    fs.writeFileSync(path.join(dataDir, 'current.json'), JSON.stringify(data));
  }
}

// ---- アプリ（先に保存する物）----
// data/・速さの計測ページ（bench）・sw.js 自身は入れない。字体と記号の画像は使ったときに保存する（字体だけで 13 MB）
const shell = walk(dist).filter(
  (f) => !f.startsWith('data/') && !f.startsWith('basemaps-assets/') && !/^data\./.test(f) && f !== 'sw.js' && !/^bench[.-]|\/bench[.-]/.test(f) && f !== 'version.json',
);
const hv = createHash('sha256');
for (const f of shell) hv.update(`${f}\n${sha(path.join(dist, f))}\n`);
hv.update(template);
// 版は中身の指紋だけ（日付を混ぜると、中身が同じでも組み立て直すたびに「新しい版」になる）。日付は表示用
const app = hv.digest('hex').slice(0, 8);
const d = new Date();
const pad = (n) => String(n).padStart(2, '0');
const built = `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`;
fs.writeFileSync(path.join(dist, 'version.json'), JSON.stringify({ app, built, data: data ? { version: data.version, label: data.label } : null }));
// 記号の画像と、よく使う字体の範囲（ラテン文字・記号）は先に保存する（電波が無い所で初めて開いても欠けない）。
// 漢字・かなは端末の字体で描くので要らない。ほかの範囲は使ったときにサービスワーカーが保存する
const assetsExtra = [
  ...['light.json', 'light.png', 'light@2x.json', 'light@2x.png'].map((f) => `basemaps-assets/sprites/v4/${f}`),
  ...['Noto Sans Regular', 'Noto Sans Medium', 'Noto Sans Italic'].flatMap((st) =>
    ['0-255', '8192-8447'].map((r) => `basemaps-assets/fonts/${encodeURIComponent(st)}/${r}.pbf`),
  ),
].filter((f) => fs.existsSync(path.join(dist, decodeURIComponent(f))));
const precache = ['./', ...shell.filter((f) => f !== 'index.html'), 'version.json', ...assetsExtra];
fs.writeFileSync(
  path.join(dist, 'sw.js'),
  template.replace('__VERSION__', app).replace('"__PRECACHE__"', JSON.stringify(precache)),
);
console.log(`アプリの版 ${app}・先に保存 ${precache.length} 個` + (data ? `・データの版 ${data.version}（${data.label}・${data.files.length} 個・${(data.bytes / 1e6).toFixed(1)} MB）` : '・データなし'));
