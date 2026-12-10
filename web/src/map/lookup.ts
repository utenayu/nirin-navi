// 分割した地図（PMTiles）の目録から、あるタイルがどのファイルに入っているかを引く。
// pipeline/split_pmtiles.py の lookup と同じ規則（試験 test/lookup.test.ts で突き合わせる）。

export interface ShardEntry {
  file: string;
  bytes: number;
  tiles: number;
}

export interface Manifest {
  version: number;
  base: string;
  base_max_zoom: number;
  max_zoom: number;
  limit_bytes: number;
  shards: Record<string, ShardEntry>;
  split: string[];
  tile_type: number;
  tile_compression: number;
  bounds: [number, number, number, number];
  base_bytes: number;
}

export interface Index {
  manifest: Manifest;
  splitSet: Set<string>;
}

export function makeIndex(manifest: Manifest): Index {
  return { manifest, splitSet: new Set(manifest.split) };
}

function key(z: number, x: number, y: number): string {
  return `${z}/${x}/${y}`;
}

// z のタイルの、ズーム s の祖先。
function ancestorKey(z: number, x: number, y: number, s: number): string {
  const d = z - s;
  return key(s, x >>> d, y >>> d);
}

// 入っているファイル名を返す。どのファイルにも無ければ null。
export function lookup(index: Index, z: number, x: number, y: number): string | null {
  const m = index.manifest;
  if (z <= m.base_max_zoom) return m.base;
  let s = m.base_max_zoom + 1;
  while (s <= z) {
    const k = ancestorKey(z, x, y, s);
    const shard = m.shards[k];
    if (shard) return shard.file;
    if (index.splitSet.has(k)) {
      if (z === s) return m.base;
      s += 1;
      continue;
    }
    return null;
  }
  return null;
}
