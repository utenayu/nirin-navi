// 道路網の取り寄せ。graph.json に書かれた分割ファイルを並べて取り寄せ、つなげて gzip を解く。

import { maybeGunzip, parseGraph, type Graph } from './graph.ts';

export interface PartInfo {
  bytes_raw: number;
  bytes_gz: number;
  parts: string[];
  sha256_gz: string;
}

export interface GraphIndex {
  nodes: number;
  edges: number;
  files: { core: PartInfo; shape: PartInfo };
}

export interface LoadTiming {
  downloadMs: number;
  gunzipMs: number;
  parseMs: number;
  bytesGz: number;
  bytesRaw: number;
}

async function fetchParts(base: string, info: PartInfo): Promise<ArrayBuffer> {
  const bufs = await Promise.all(
    info.parts.map(async (name) => {
      const r = await fetch(new URL(name, base));
      if (!r.ok) throw new Error(`${name} を取り寄せられません（${r.status}）`);
      return new Uint8Array(await r.arrayBuffer());
    }),
  );
  const total = bufs.reduce((n, b) => n + b.length, 0);
  const all = new Uint8Array(total);
  let off = 0;
  for (const b of bufs) {
    all.set(b, off);
    off += b.length;
  }
  return all.buffer;
}

/** base は graph.json のある場所（末尾は /）。 */
export async function loadGraph(base: string): Promise<{ graph: Graph; index: GraphIndex; timing: LoadTiming }> {
  const t0 = performance.now();
  const r = await fetch(new URL('graph.json', base));
  if (!r.ok) throw new Error(`graph.json を取り寄せられません（${r.status}）`);
  const index = (await r.json()) as GraphIndex;
  const gz = await fetchParts(base, index.files.core);
  const t1 = performance.now();
  const raw = await maybeGunzip(gz);
  const t2 = performance.now();
  const graph = parseGraph(raw);
  const t3 = performance.now();
  return {
    graph,
    index,
    timing: {
      downloadMs: t1 - t0, gunzipMs: t2 - t1, parseMs: t3 - t2,
      bytesGz: gz.byteLength, bytesRaw: raw.byteLength,
    },
  };
}
