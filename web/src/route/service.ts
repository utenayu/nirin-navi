// 経路の用意: 道路網を読み、出発地・目的地を近くの節点に合わせて経路を探し、描く線を作る。
// 線の形（shape）は大きい（愛知で gzip 約 20 MB）ので、最初の経路を出した後に裏で読み、読めたら線を描き直す。

import { CLASS_RULES, Router, type RouteOptions, type RouteResult } from './astar.ts';
import { F_REVERSED, maybeGunzip, parseGraph, type Graph } from './graph.ts';
import { loadGraph, type GraphIndex } from './load.ts';

export interface LonLat {
  lon: number;
  lat: number;
}

export interface Plan {
  result: RouteResult;
  from: LonLat;
  to: LonLat;
  coords: [number, number][]; // 描く線（経度・緯度）
  detailed: boolean; // 線の形を使ったか（false は交差点を直線で結んだ線）
  meters: number; // 出発地・目的地から道までの直線を足した距離
  seconds: number;
}

/** 道までの距離がこれより遠い節点は使わない（m）。 */
const SNAP_MAX = 500;

export class RouteService {
  readonly graph: Graph;
  readonly index: GraphIndex;
  private readonly base: string;
  private readonly router: Router;
  private shapePromise: Promise<boolean> | null = null;

  constructor(graph: Graph, index: GraphIndex, base: string) {
    this.graph = graph;
    this.index = index;
    this.base = base;
    this.router = new Router(graph);
  }

  static async open(base: string): Promise<RouteService> {
    const { graph, index } = await loadGraph(base);
    return new RouteService(graph, index, base);
  }

  get hasShape(): boolean {
    return this.graph.shapeLon.length > 0;
  }

  /** 線の形を読む（1 回だけ）。読めたら true。 */
  loadShape(): Promise<boolean> {
    if (!this.shapePromise) {
      this.shapePromise = (async () => {
        const info = this.index.files.shape;
        const bufs = await Promise.all(
          info.parts.map(async (name) => {
            const r = await fetch(new URL(name, this.base));
            if (!r.ok) throw new Error(`${name} を取り寄せられません（${r.status}）`);
            return new Uint8Array(await r.arrayBuffer());
          }),
        );
        const all = new Uint8Array(bufs.reduce((n, b) => n + b.length, 0));
        let off = 0;
        for (const b of bufs) {
          all.set(b, off);
          off += b.length;
        }
        const g = parseGraph(await maybeGunzip(all.buffer));
        this.graph.segFirst = g.segFirst;
        this.graph.segLast = g.segLast;
        this.graph.shapeLon = g.shapeLon;
        this.graph.shapeLat = g.shapeLat;
        return true;
      })().catch((e) => {
        this.shapePromise = null; // 次にもう一度試す
        throw e;
      });
    }
    return this.shapePromise;
  }

  /** 座標に近い節点（その区分で出入りできるもの）を近い順に k 個。 */
  nearest(p: LonLat, mask: number, k = 6): { node: number; meters: number }[] {
    const { nodeLon, nodeLat, csrOffset, edgeFlags } = this.graph;
    const x = p.lon * 1e7;
    const y = p.lat * 1e7;
    const cosLat = Math.cos((p.lat * Math.PI) / 180);
    const lim = (SNAP_MAX / 0.0111195) ** 2; // 1e-7 度単位の距離の 2 乗
    const best: { node: number; d: number }[] = [];
    for (let v = 0; v < nodeLon.length; v++) {
      const dx = (nodeLon[v] - x) * cosLat;
      const dy = nodeLat[v] - y;
      const d = dx * dx + dy * dy;
      if (d > lim || (best.length === k && d >= best[k - 1].d)) continue;
      let ok = false;
      for (let e = csrOffset[v], end = csrOffset[v + 1]; e < end; e++) {
        if (edgeFlags[e] & mask) {
          ok = true;
          break;
        }
      }
      if (!ok) continue;
      if (best.length === k) best.pop();
      let i = best.length;
      while (i > 0 && best[i - 1].d > d) i--;
      best.splice(i, 0, { node: v, d });
    }
    return best.map((b) => ({ node: b.node, meters: Math.sqrt(b.d) * 0.0111195 }));
  }

  /**
   * 経路を探す。出発地・目的地それぞれ近い節点を何個か試す（近い点が孤立した短い道のことがあるため）。
   * 見つからなければ null。
   */
  plan(from: LonLat, to: LonLat, opt: RouteOptions): Plan | null {
    const mask = CLASS_RULES[opt.cls].mask;
    const starts = this.nearest(from, mask);
    const ends = this.nearest(to, mask);
    for (const s of starts) {
      for (const t of ends) {
        if (s.node === t.node) continue;
        const r = this.router.route(s.node, t.node, opt);
        if (!r.found) continue;
        const walk = s.meters + t.meters; // 道までの直線（時速 20 km で見積もる）
        return {
          result: r, from, to,
          coords: [[from.lon, from.lat], ...this.lineOf(r), [to.lon, to.lat]],
          detailed: this.hasShape,
          meters: r.meters + walk,
          seconds: r.seconds + walk / (20 / 3.6),
        };
      }
    }
    return null;
  }

  /** 経路の線（形があれば形、無ければ節点を結ぶ）。 */
  lineOf(r: RouteResult): [number, number][] {
    const g = this.graph;
    const out: [number, number][] = [];
    const push = (lon: number, lat: number) => {
      const last = out[out.length - 1];
      if (!last || last[0] !== lon || last[1] !== lat) out.push([lon, lat]);
    };
    if (!this.hasShape) {
      for (const v of r.nodes) push(g.nodeLon[v] / 1e7, g.nodeLat[v] / 1e7);
      return out;
    }
    for (const e of r.edges) {
      const seg = g.edgeSeg[e];
      const a = g.segFirst[seg];
      const b = g.segLast[seg];
      if (g.edgeFlags[e] & F_REVERSED) {
        for (let i = b; i >= a; i--) push(g.shapeLon[i] / 1e7, g.shapeLat[i] / 1e7);
      } else {
        for (let i = a; i <= b; i++) push(g.shapeLon[i] / 1e7, g.shapeLat[i] / 1e7);
      }
    }
    return out;
  }
}
