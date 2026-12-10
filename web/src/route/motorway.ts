// 高速・有料道路の案内に使う表（graph/motorway.json。pipeline/build_graph.py が道路網と一緒に作る）と、
// 経路のうち高速の上を走る範囲・降りられる分かれ道・料金所の位置（経路の始めからの距離）を出す。

import { F_MOTORWAY, F_TOLL, type Graph } from './graph.ts';
import type { Plan } from './service.ts';

export interface MotorwayJson {
  source?: { graph_core_sha256?: string };
  names: string[];
  segs: [number, number, number][]; // [区間, 道の名前の番号, 方面の番号]（無ければ -1）
  junctions: [number, number, string][]; // [節点, 名前の番号, 番号の字]
  tolls: [number, number, number][]; // [経度e5, 緯度e5, 名前の番号]
}

export class MotorwayIndex {
  readonly segName = new Map<number, string>();
  readonly segDest = new Map<number, string>();
  readonly junction = new Map<number, { name: string; ref: string }>();
  readonly tolls: { lon: number; lat: number; name: string }[];

  constructor(d: MotorwayJson) {
    const nm = (i: number) => (i >= 0 ? d.names[i] ?? '' : '');
    for (const [s, a, b] of d.segs) {
      if (a >= 0) this.segName.set(s, nm(a));
      if (b >= 0) this.segDest.set(s, nm(b));
    }
    for (const [v, a, ref] of d.junctions) this.junction.set(v, { name: nm(a), ref });
    this.tolls = d.tolls.map(([x, y, a]) => ({ lon: x / 1e5, lat: y / 1e5, name: nm(a) }));
  }
}

/** 高速・有料道路の区間か（料金所のある有料道路も含む） */
export const isHighwayEdge = (flags: number): boolean => (flags & (F_MOTORWAY | F_TOLL)) !== 0;

export interface MotorwayProfile {
  ranges: [number, number][]; // 高速・自動車専用道路（F_MOTORWAY）の上を走る範囲（経路の始めからの m）
  leaves: number[]; // その範囲の中で、経路と別の道へ分かれられる地点（降り口・JCT・範囲の始め）
  tolls: number[]; // 経路の上の料金所（500 m 以内に続くものは 1 つ。名古屋IC は 300 m おきに 2 つあった）
}

const R = 6371008.8;
const RAD = Math.PI / 180;
// 料金所は経路の道そのものの上にあるものだけ（2026-12-11 の実データで、経路の道の上は線から 0〜0.6 m、
// 隣のランプ・レーンの料金所は 6〜33 m だった。座標の丸めは約 1 m）
const TOLL_NEAR_M = 3;

/** 経路の線の上の距離（cum）を節点ごとに出したもの */
function cumulative(coords: [number, number][]): number[] {
  const out = [0];
  for (let i = 1; i < coords.length; i++) {
    const [x0, y0] = coords[i - 1];
    const [x1, y1] = coords[i];
    const kx = Math.cos(((y0 + y1) / 2) * RAD);
    out.push(out[i - 1] + Math.hypot((x1 - x0) * kx, y1 - y0) * RAD * R);
  }
  return out;
}

export function motorwayProfile(g: Graph, plan: Plan, mask: number, mw?: MotorwayIndex | null): MotorwayProfile {
  const { nodes, edges } = plan.result;
  const cum = cumulative(plan.coords);
  const at = (k: number) => cum[plan.nodeAt[k]] ?? 0;
  const ranges: [number, number][] = [];
  const leaves: number[] = [];
  for (let k = 0; k < edges.length; k++) {
    const f = g.edgeFlags[edges[k]];
    if (!(f & F_MOTORWAY)) continue;
    const a = at(k);
    const b = at(k + 1);
    const last = ranges[ranges.length - 1];
    if (last && a - last[1] < 1) last[1] = b;
    else {
      ranges.push([a, b]);
      leaves.push(a);
    }
    // 節点 k+1 で、経路の次の辺のほかにも出られる辺があれば、そこで経路から外れうる
    const v = nodes[k + 1];
    if (k + 1 < edges.length && g.edgeFlags[edges[k + 1]] & F_MOTORWAY) {
      for (let e = g.csrOffset[v]; e < g.csrOffset[v + 1]; e++) {
        if (e !== edges[k + 1] && g.edgeFlags[e] & mask && g.edgeTo[e] !== nodes[k]) {
          leaves.push(b);
          break;
        }
      }
    }
  }
  // 料金所: 高速・有料道路の区間の線から 30 m 以内のもの
  const tolls: number[] = [];
  if (mw && mw.tolls.length) {
    const hwAt: boolean[] = new Array(plan.coords.length).fill(false);
    for (let k = 0; k < edges.length; k++) {
      if (!isHighwayEdge(g.edgeFlags[edges[k]])) continue;
      for (let i = plan.nodeAt[k]; i <= plan.nodeAt[k + 1]; i++) hwAt[i] = true;
    }
    for (const t of mw.tolls) {
      const kx = Math.cos(t.lat * RAD) * RAD * R;
      const ky = RAD * R;
      let best = Infinity;
      let bestAt = 0;
      for (let i = 0; i + 1 < plan.coords.length; i++) {
        if (!hwAt[i] || !hwAt[i + 1]) continue;
        const ax = (plan.coords[i][0] - t.lon) * kx;
        const ay = (plan.coords[i][1] - t.lat) * ky;
        const bx = (plan.coords[i + 1][0] - t.lon) * kx;
        const by = (plan.coords[i + 1][1] - t.lat) * ky;
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const u = l2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / l2)) : 0;
        const d = Math.hypot(ax + dx * u, ay + dy * u);
        if (d < best) {
          best = d;
          bestAt = cum[i] + (cum[i + 1] - cum[i]) * u;
        }
      }
      if (best <= TOLL_NEAR_M) tolls.push(bestAt);
    }
    tolls.sort((a, b) => a - b);
  }
  const merged = tolls.filter((t, i) => i === 0 || t - tolls[i - 1] > 500);
  return { ranges, leaves: [...new Set(leaves)].sort((a, b) => a - b), tolls: merged };
}
