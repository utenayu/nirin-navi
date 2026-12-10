// 経路の用意: 道路網を読み、出発地・目的地を近くの節点に合わせて経路を探し、描く線を作る。
// 線の形（shape）は大きい（愛知で gzip 約 20 MB）ので、最初の経路を出した後に裏で読み、読めたら線を描き直す。

import { CLASS_RULES, Router, type RouteOptions, type RouteResult } from './astar.ts';
import { F_MOTORWAY, F_REVERSED, maybeGunzip, parseGraph, type Graph } from './graph.ts';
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
/** 別の経路: 出した経路の区間の重みをこの倍率で重ねて探し直す */
export const ALT_PENALTY = 1.4;
/** 別の経路: いちばん速い経路よりこれ（倍）と 2 分を超えて遅いものは出さない */
export const ALT_MAX_RATIO = 1.4;
/** 別の経路: 出した経路と重なる長さがこの割合を超えるものは出さない */
export const ALT_MAX_SHARE = 0.7;

export class RouteService {
  readonly graph: Graph;
  readonly index: GraphIndex;
  private readonly base: string;
  private readonly router: Router;
  private shapePromise: Promise<boolean> | null = null;
  private nSeg = 0;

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

  /** 座標に近い節点（その区分で出入りできるもの。need を渡せばその旗を持つ辺があるもの）を近い順に k 個。 */
  nearest(p: LonLat, mask: number, k = 6, need = 0, maxM = SNAP_MAX): { node: number; meters: number }[] {
    const { nodeLon, nodeLat, csrOffset, edgeFlags } = this.graph;
    const x = p.lon * 1e7;
    const y = p.lat * 1e7;
    const cosLat = Math.cos((p.lat * Math.PI) / 180);
    const lim = (maxM / 0.0111195) ** 2; // 1e-7 度単位の距離の 2 乗
    const best: { node: number; d: number }[] = [];
    for (let v = 0; v < nodeLon.length; v++) {
      const dx = (nodeLon[v] - x) * cosLat;
      const dy = nodeLat[v] - y;
      const d = dx * dx + dy * dy;
      if (d > lim || (best.length === k && d >= best[k - 1].d)) continue;
      let ok = false;
      for (let e = csrOffset[v], end = csrOffset[v + 1]; e < end; e++) {
        if (edgeFlags[e] & mask && (edgeFlags[e] & need) === need) {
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
  plan(from: LonLat, to: LonLat, opt: RouteOptions, heading?: number | null, onMotorway = false): Plan | null {
    const mask = CLASS_RULES[opt.cls].mask;
    let starts = this.nearest(from, mask, heading == null ? 6 : 12);
    const mwStart = new Set<number>(); // 高速の上の前方の節点（そこまでの直線は高速の速さで見積もる）
    if (heading != null) {
      // 走行中に探し直すときは、進んでいる向きの前方（差が 90° 以内）の節点を先に試す（後ろの節点から出ると U ターンになる）
      const g = this.graph;
      const cosLat = Math.cos((from.lat * Math.PI) / 180);
      const diff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);
      const brgTo = (ax: number, ay: number, v: number) =>
        (Math.atan2((g.nodeLon[v] / 1e7 - ax) * Math.cos((ay * Math.PI) / 180), g.nodeLat[v] / 1e7 - ay) * 180) / Math.PI;
      const ahead = (v: number) => {
        const brg = (Math.atan2((g.nodeLon[v] / 1e7 - from.lon) * cosLat, g.nodeLat[v] / 1e7 - from.lat) * 180) / Math.PI;
        return diff(brg, heading) <= 90;
      };
      starts = [...starts.filter((s) => ahead(s.node)), ...starts.filter((s) => !ahead(s.node))];
      if (onMotorway) {
        // 高速の上で探し直すときは、前方 3 km 以内の高速の節点のうち、進む向きへ高速が続くもの（反対車線でない）から
        // 先に試す。高速の節点は数百 m〜数 km おきなので、近くの一般道（高架の下）の節点より先にする
        const goes = (v: number) => {
          for (let e = g.csrOffset[v]; e < g.csrOffset[v + 1]; e++) {
            const f = g.edgeFlags[e];
            if (f & mask && f & F_MOTORWAY && diff(brgTo(g.nodeLon[v] / 1e7, g.nodeLat[v] / 1e7, g.edgeTo[e]), heading) <= 60) return true;
          }
          return false;
        };
        const mw = this.nearest(from, mask, 12, F_MOTORWAY, 3000).filter((s) => ahead(s.node) && goes(s.node)).slice(0, 3);
        starts = [...mw, ...starts.filter((s) => !mw.some((m) => m.node === s.node))];
        for (const m of mw) mwStart.add(m.node);
      }
    }
    const ends = this.nearest(to, mask);
    for (const s of starts) {
      for (const t of ends) {
        if (s.node === t.node) continue;
        const r = this.router.route(s.node, t.node, opt);
        if (!r.found) continue;
        const walk = s.meters + t.meters; // 道までの直線（時速 20 km で見積もる。高速の上の前方の節点までは 80 km）
        return {
          result: r, from, to,
          ...this.geometry(r, from, to),
          detailed: this.hasShape,
          heading: heading ?? null,
          meters: r.meters + walk,
          seconds: r.seconds + s.meters / ((mwStart.has(s.node) ? 80 : 20) / 3.6) + t.meters / (20 / 3.6),
        };
      }
    }
    return null;
  }

  /**
   * 別の経路を want 本まで探す（base と同じ出発・到着の節点から）。出した経路の区間を重く見て探し直し、
   * 遅すぎるもの・出した経路と重なりすぎるものは捨てる。速い順に返す。
   */
  alternatives(base: Plan, opt: RouteOptions, want = 2): Plan[] {
    const r0 = base.result;
    if (!r0.found || r0.nodes.length < 2) return [];
    const g = this.graph;
    const s = r0.nodes[0];
    const t = r0.nodes[r0.nodes.length - 1];
    const walk = base.meters - r0.meters;
    if (!this.nSeg) {
      let m = 0;
      for (let e = 0; e < g.edgeSeg.length; e++) if (g.edgeSeg[e] > m) m = g.edgeSeg[e];
      this.nSeg = m + 1;
    }
    const pen = new Float32Array(this.nSeg).fill(1);
    const mark = (r: RouteResult) => {
      for (const e of r.edges) pen[g.edgeSeg[e]] *= ALT_PENALTY;
    };
    const chosen: RouteResult[] = [r0];
    const out: Plan[] = [];
    mark(r0);
    for (let i = 0; i < want + 3 && out.length < want; i++) {
      const r = this.router.route(s, t, { ...opt, segPenalty: pen });
      if (!r.found) break;
      mark(r);
      if (r.seconds > r0.seconds * ALT_MAX_RATIO + 120) break; // 重みを重ねるほど遅い道になる
      if (chosen.some((c) => sharedShare(g, c, r) > ALT_MAX_SHARE)) continue;
      chosen.push(r);
      out.push({
        result: r, from: base.from, to: base.to,
        ...this.geometry(r, base.from, base.to),
        detailed: this.hasShape,
        heading: null,
        meters: r.meters + walk,
        seconds: r.seconds + walk / (20 / 3.6),
      });
    }
    return out.sort((a, b) => a.seconds - b.seconds);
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

/** 経路 b の長さのうち、経路 a と同じ区間を通る割合。 */
export function sharedShare(g: Graph, a: RouteResult, b: RouteResult): number {
  const segs = new Set<number>();
  for (const e of a.edges) segs.add(g.edgeSeg[e]);
  let shared = 0;
  let all = 0;
  for (const e of b.edges) {
    all += g.edgeLenDm[e];
    if (segs.has(g.edgeSeg[e])) shared += g.edgeLenDm[e];
  }
  return all > 0 ? shared / all : 1;
}
