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
  coords: [number, number][]; // 描く線（経度・緯度）。先頭は出発地、最後は目的地
  nodeAt: number[]; // 経路の節点（result.nodes）が coords の何番目か
  detailed: boolean; // 線の形を使ったか（false は交差点を直線で結んだ線）
  heading?: number | null; // 走行中に探し直したときの進む向き（最初の交差点の案内に使う）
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
  plan(from: LonLat, to: LonLat, opt: RouteOptions, heading?: number | null): Plan | null {
    const mask = CLASS_RULES[opt.cls].mask;
    let starts = this.nearest(from, mask, heading == null ? 6 : 12);
    if (heading != null) {
      // 走行中に探し直すときは、進んでいる向きの前方（差が 90° 以内）の節点を先に試す（後ろの節点から出ると U ターンになる）
      const g = this.graph;
      const cosLat = Math.cos((from.lat * Math.PI) / 180);
      const ahead = (v: number) => {
        const brg = (Math.atan2((g.nodeLon[v] / 1e7 - from.lon) * cosLat, g.nodeLat[v] / 1e7 - from.lat) * 180) / Math.PI;
        return Math.abs(((brg - heading + 540) % 360) - 180) <= 90;
      };
      starts = [...starts.filter((s) => ahead(s.node)), ...starts.filter((s) => !ahead(s.node))];
    }
    const ends = this.nearest(to, mask);
    for (const s of starts) {
      for (const t of ends) {
        if (s.node === t.node) continue;
        const r = this.router.route(s.node, t.node, opt);
        if (!r.found) continue;
        const walk = s.meters + t.meters; // 道までの直線（時速 20 km で見積もる）
        return {
          result: r, from, to,
          ...this.geometry(r, from, to),
          detailed: this.hasShape,
          heading: heading ?? null,
          meters: r.meters + walk,
          seconds: r.seconds + walk / (20 / 3.6),
        };
      }
    }
    return null;
  }

  /** 経路の線（出発地・目的地つき）と、節点が線の何番目か。形があれば形、無ければ節点を結ぶ。 */
  geometry(r: RouteResult, from: LonLat, to: LonLat): { coords: [number, number][]; nodeAt: number[] } {
    const g = this.graph;
    const coords: [number, number][] = [[from.lon, from.lat]];
    const nodeAt: number[] = [];
    const push = (lon: number, lat: number) => {
      const last = coords[coords.length - 1];
      if (last[0] !== lon || last[1] !== lat) coords.push([lon, lat]);
    };
    const node = (v: number) => {
      push(g.nodeLon[v] / 1e7, g.nodeLat[v] / 1e7);
      nodeAt.push(coords.length - 1);
    };
    if (r.nodes.length) node(r.nodes[0]);
    for (let k = 0; k < r.edges.length; k++) {
      const e = r.edges[k];
      if (this.hasShape) {
        const seg = g.edgeSeg[e];
        const a = g.segFirst[seg];
        const b = g.segLast[seg];
        // 両端（節点）を除いた途中の点
        if (g.edgeFlags[e] & F_REVERSED) {
          for (let i = b - 1; i > a; i--) push(g.shapeLon[i] / 1e7, g.shapeLat[i] / 1e7);
        } else {
          for (let i = a + 1; i < b; i++) push(g.shapeLon[i] / 1e7, g.shapeLat[i] / 1e7);
        }
      }
      node(r.nodes[k + 1]);
    }
    push(to.lon, to.lat);
    return { coords, nodeAt };
  }
}
