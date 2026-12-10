// 地図の目録の引き方（src/map/lookup.ts）が Python の pipeline/split_pmtiles.py の lookup と
// 同じ答えを返すかを、作った目録と、あれば実物の目録（public/data/tiles/manifest.json）で確かめる。
// 実行: npm test（web フォルダで）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { lookup, makeIndex, type Manifest } from '../src/map/lookup.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const python = join(root, '.venv/bin/python');

// 経度・緯度の範囲に入るタイルを z0..maxZ で全部並べる（範囲の外側を 1 枚ずつ足す）。
function tilesIn(bounds: number[], maxZ: number): number[][] {
  const out: number[][] = [];
  for (let z = 0; z <= maxZ; z++) {
    const n = 2 ** z;
    const tx = (lon: number) => Math.floor(((lon + 180) / 360) * n);
    const ty = (lat: number) => {
      const r = (lat * Math.PI) / 180;
      return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
    };
    const x0 = Math.max(0, tx(bounds[0]) - 1), x1 = Math.min(n - 1, tx(bounds[2]) + 1);
    const y0 = Math.max(0, ty(bounds[3]) - 1), y1 = Math.min(n - 1, ty(bounds[1]) + 1);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([z, x, y]);
  }
  return out;
}

function pythonAnswers(manifestPath: string, tiles: number[][]): (string | null)[] {
  const dir = mkdtempSync(join(tmpdir(), 'lookup-'));
  try {
    const tilesPath = join(dir, 'tiles.json');
    writeFileSync(tilesPath, JSON.stringify(tiles));
    const code = [
      'import json, sys',
      `sys.path.insert(0, ${JSON.stringify(join(root, 'pipeline'))})`,
      'from split_pmtiles import lookup',
      'm = json.load(open(sys.argv[1]))',
      "m['split_set'] = set(m['split'])",
      'print(json.dumps([lookup(m, z, x, y) for z, x, y in json.load(open(sys.argv[2]))]))',
    ].join('\n');
    return JSON.parse(execFileSync(python, ['-c', code, manifestPath, tilesPath], { maxBuffer: 1 << 28 }).toString());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function compare(manifestPath: string, maxZ: number): { total: number; found: number } {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
  const tiles = tilesIn(manifest.bounds, maxZ);
  const expected = pythonAnswers(manifestPath, tiles);
  const index = makeIndex(manifest);
  let found = 0;
  tiles.forEach(([z, x, y], i) => {
    const got = lookup(index, z, x, y);
    assert.equal(got, expected[i], `${z}/${x}/${y}`);
    if (got) found++;
  });
  return { total: tiles.length, found };
}

test('作った目録で Python と同じ答え', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
  try {
    // ズーム 10 の 1 枚を分け、その子の 1 枚をさらに分けた目録。
    const manifest: Manifest = {
      version: 1, base: 'base.pmtiles', base_max_zoom: 9, max_zoom: 14, limit_bytes: 1,
      shards: {
        '10/900/405': { file: 's/10-900-405.pmtiles', bytes: 1, tiles: 1 },
        '11/1802/808': { file: 's/11-1802-808.pmtiles', bytes: 1, tiles: 1 },
        '11/1803/808': { file: 's/11-1803-808.pmtiles', bytes: 1, tiles: 1 },
        '11/1802/809': { file: 's/11-1802-809.pmtiles', bytes: 1, tiles: 1 },
        '12/3606/1618': { file: 's/12-3606-1618.pmtiles', bytes: 1, tiles: 1 },
      },
      split: ['10/901/404', '11/1803/809'],
      tile_type: 1, tile_compression: 2, bounds: [136.6, 34.5, 137.9, 35.5], base_bytes: 1,
    };
    const path = join(dir, 'manifest.json');
    writeFileSync(path, JSON.stringify(manifest));
    const r = compare(path, 13);
    assert.ok(r.found > 0 && r.found < r.total, `一部だけ見つかるはず ${r.found}/${r.total}`);
    console.log(`作った目録: ${r.total} 枚を照合、ファイルあり ${r.found} 枚`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const real = fileURLToPath(new URL('../public/data/tiles/manifest.json', import.meta.url));
test('実物の目録で Python と同じ答え', { skip: !existsSync(real) && '実物の目録が無い' }, () => {
  const r = compare(real, 13);
  assert.ok(r.found > 0);
  console.log(`実物の目録: ${r.total} 枚を照合、ファイルあり ${r.found} 枚`);
});
