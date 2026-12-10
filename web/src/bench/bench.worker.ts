// 段階 0: 端末の中での経路探索の速さを測る（Web Worker で動かす。本番も Worker で探す）。

import { CLASS_RULES, distanceM, nearestNode, Router, type VehicleClass } from '../route/astar.ts';
import { loadGraph } from '../route/load.ts';

export interface BenchRow {
  cls: VehicleClass;
  bucket: string;
  ms: number[];
  settled: number[];
  km: number[];
  minutes: number[];
  notFound: number;
}

export type BenchMessage =
  | { type: 'progress'; text: string }
  | { type: 'loaded'; nodes: number; edges: number; timing: Record<string, number> }
  | { type: 'row'; row: BenchRow }
  | { type: 'done'; totalMs: number }
  | { type: 'error'; text: string };

// 名古屋駅のあたり（つながった道路の中心として使う）
const CENTER = { lon: 136.8815, lat: 35.1709 };
const BUCKETS: [string, number, number][] = [
  ['2〜5km', 2000, 5000],
  ['10〜20km', 10000, 20000],
  ['30〜60km', 30000, 60000],
];
const PER_BUCKET = 5;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const post = (m: BenchMessage) => (self as unknown as Worker).postMessage(m);

self.onmessage = async (ev: MessageEvent<{ base: string }>) => {
  const t0 = performance.now();
  try {
    post({ type: 'progress', text: '道路網を取り寄せています…' });
    const { graph, timing } = await loadGraph(ev.data.base);
    post({ type: 'loaded', nodes: graph.nodeLon.length, edges: graph.edgeTo.length, timing: { ...timing } });
    const router = new Router(graph);
    // 名古屋駅にいちばん近い節点は孤立した短い道のことがある（実際にそうだった）。
    // 候補のうち、通れる範囲がいちばん広い節点を基準にする
    const n = graph.nodeLon.length;
    const candidates = [nearestNode(graph, CENTER.lon, CENTER.lat), ...[1, 3, 5, 7].map((k) => Math.floor((k * n) / 8))];
    for (const cls of Object.keys(CLASS_RULES) as VehicleClass[]) {
      post({ type: 'progress', text: `${CLASS_RULES[cls].label}: つながった道を調べています…` });
      let ok: Uint8Array = new Uint8Array(0);
      let best = -1;
      for (const c of candidates) {
        const seen = router.reachable(c, cls);
        let count = 0;
        for (let v = 0; v < seen.length; v++) count += seen[v];
        if (count > best) {
          best = count;
          ok = seen;
        }
      }
      const pool: number[] = [];
      for (let v = 0; v < ok.length; v++) if (ok[v]) pool.push(v);
      const rand = rng(12345);
      for (const [label, lo, hi] of BUCKETS) {
        const row: BenchRow = { cls, bucket: label, ms: [], settled: [], km: [], minutes: [], notFound: 0 };
        let tries = 0;
        while (row.ms.length + row.notFound < PER_BUCKET && tries < 200000) {
          tries++;
          const a = pool[Math.floor(rand() * pool.length)];
          const b = pool[Math.floor(rand() * pool.length)];
          const d = distanceM(graph, a, b);
          if (d < lo || d > hi) continue;
          post({ type: 'progress', text: `${CLASS_RULES[cls].label} ${label}: ${row.ms.length + row.notFound + 1} 本目` });
          const r = router.route(a, b, { cls });
          if (!r.found) {
            row.notFound++;
            continue;
          }
          row.ms.push(r.ms);
          row.settled.push(r.settled);
          row.km.push(r.meters / 1000);
          row.minutes.push(r.seconds / 60);
        }
        post({ type: 'row', row });
      }
    }
    post({ type: 'done', totalMs: performance.now() - t0 });
  } catch (e) {
    post({ type: 'error', text: e instanceof Error ? `${e.name}: ${e.message}` : String(e) });
  }
};
