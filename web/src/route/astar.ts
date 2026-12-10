// 端末の中で動く経路探索（A*）。所要時間（秒）を最小にする。
// 二段階右折の重み（twostep）、JARTIC の一方通行・通行止め（blocked）、OSM の右左折禁止（turns）を入れられる。
// 別の経路を探すときは、前に出した経路の区間を重く見る（segPenalty）。所要時間（seconds）は重みを除いた値。

import { F_MOPED, F_MOTO, F_MOTORWAY, F_SMALL, F_TOLL, type Graph } from './graph.ts';

export type VehicleClass = 'moped' | 'small' | 'moto';

/** 区分ごとの通れる印と、所要時間の計算に使う最高速度（km/h）。 */
export const CLASS_RULES: Record<VehicleClass, { mask: number; capKmh: number; label: string }> = {
  moped: { mask: F_MOPED, capKmh: 30, label: '原付一種' },
  small: { mask: F_SMALL, capKmh: 60, label: '原付二種' },
  moto: { mask: F_MOTO, capKmh: 120, label: '126cc以上' },
};

export interface RouteOptions {
  cls: VehicleClass;
  /** 高速道路・自動車専用道路を使わない（走れるのは 126cc 以上だけ） */
  avoidMotorway?: boolean;
  /** 高速道路でない有料道路を使わない */
  avoidToll?: boolean;
  /** 二段階右折になる交差点（節点 → 確かな入り方の向き）。原付一種のときだけ渡す */
  twostep?: Map<number, number[]>;
  /** 二段階右折に足す時間（秒）。信号を 2 回待つ分の目安 */
  twostepPenalty?: number;
  /** 通れない辺（1 = 通れない）。JARTIC の一方通行・通行止めのうち、今の時刻と区分に効くもの（restrict.ts） */
  blocked?: Uint8Array;
  /** 曲がる向きの規制（経由の節点 → [入る区間, 出る区間, only]）。turns.json から turnIndex で作る */
  turns?: TurnIndex;
  /** 区間ごとの重みの倍率（別の経路を探すとき。1 より大きいと避ける）。所要時間には入れない */
  segPenalty?: Float32Array;
}

/** 曲がる向きの規制の表。only が 1 の規則は「その区間から入ったら、出る区間はこれだけ」。 */
export type TurnIndex = Map<number, [number, number, number][]>;

/** turns.json の [経由の節点, 入る区間, 出る区間, only] から表を作る。 */
export function turnIndex(turns: [number, number, number, number][]): TurnIndex {
  const m: TurnIndex = new Map();
  for (const [via, from, to, only] of turns) {
    let l = m.get(via);
    if (!l) m.set(via, (l = []));
    l.push([from, to, only]);
  }
  return m;
}

/** 節点 via に区間 fromSeg から入って、区間 toSeg へ出るのを規制が禁じるか。 */
export function turnForbidden(rules: [number, number, number][], fromSeg: number, toSeg: number): boolean {
  let only = false;
  for (const [f, t, o] of rules) {
    if (f !== fromSeg) continue;
    if (o) {
      if (t === toSeg) return false;
      only = true;
    } else if (t === toSeg) return true;
  }
  return only;
}

/** 節点 a から b への向き（度、北が 0 で右回り）。 */
function nodeBearing(g: Graph, a: number, b: number): number {
  const cosLat = Math.cos((g.nodeLat[a] / 1e7) * (Math.PI / 180));
  const dx = (g.nodeLon[b] - g.nodeLon[a]) * cosLat;
  const dy = g.nodeLat[b] - g.nodeLat[a];
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
}

/** 右折（右へ 45〜150°）か。 */
function isRightTurn(inB: number, outB: number): boolean {
  const d = ((outB - inB + 540) % 360) - 180;
  return d >= 45 && d <= 150;
}

/** 使わない区間か（設定の高速道路・その他の有料道路）。 */
export function avoided(f: number, avoidMotorway: boolean, avoidToll: boolean): boolean {
  if (avoidMotorway && f & F_MOTORWAY) return true;
  return avoidToll && (f & (F_TOLL | F_MOTORWAY)) === F_TOLL;
}

export interface RouteResult {
  found: boolean;
  nodes: number[];
  edges: number[];
  seconds: number;
  meters: number;
  settled: number;
  ms: number;
}

const M_PER_E7 = 111195 / 1e7; // 緯度 1e-7 度あたりのメートル

export class Router {
  private readonly g: Graph;
  private readonly gScore: Float64Array;
  private readonly pure: Float64Array; // 重み（segPenalty）を除いた所要時間
  private readonly parentEdge: Int32Array;
  private readonly parentNode: Int32Array;
  private readonly closed: Uint8Array;
  private touched: Int32Array;
  private nTouched = 0;
  private heapNode: Int32Array;
  private heapKey: Float64Array;
  private heapSize = 0;
  private readonly vmaxCache = new Map<string, number>();

  constructor(g: Graph) {
    this.g = g;
    const n = g.nodeLon.length;
    this.gScore = new Float64Array(n).fill(Infinity);
    this.pure = new Float64Array(n);
    this.parentEdge = new Int32Array(n).fill(-1);
    this.parentNode = new Int32Array(n).fill(-1);
    this.closed = new Uint8Array(n);
    this.touched = new Int32Array(1 << 16);
    this.heapNode = new Int32Array(1 << 16);
    this.heapKey = new Float64Array(1 << 16);
  }

  /** その区分で使う区間の最高速度（m/s）。目安（heuristic）が過大にならないように実データから取る。 */
  private vmax(mask: number, capKmh: number, avoid: boolean, avoidToll: boolean): number {
    const k = `${mask}/${capKmh}/${avoid}/${avoidToll}`;
    const hit = this.vmaxCache.get(k);
    if (hit !== undefined) return hit;
    const { edgeFlags, edgeSpeed } = this.g;
    let best = 1;
    for (let e = 0; e < edgeFlags.length; e++) {
      const f = edgeFlags[e];
      if (!(f & mask) || avoided(f, avoid, avoidToll)) continue;
      const v = Math.min(edgeSpeed[e], capKmh);
      if (v > best) best = v;
    }
    const ms = best / 3.6;
    this.vmaxCache.set(k, ms);
    return ms;
  }

  private touch(v: number): void {
    if (this.nTouched === this.touched.length) {
      const t = new Int32Array(this.touched.length * 2);
      t.set(this.touched);
      this.touched = t;
    }
    this.touched[this.nTouched++] = v;
  }

  private reset(): void {
    for (let i = 0; i < this.nTouched; i++) {
      const v = this.touched[i];
      this.gScore[v] = Infinity;
      this.parentEdge[v] = -1;
      this.parentNode[v] = -1;
      this.closed[v] = 0;
    }
    this.nTouched = 0;
    this.heapSize = 0;
  }

  private push(v: number, key: number): void {
    if (this.heapSize === this.heapNode.length) {
      const n2 = new Int32Array(this.heapNode.length * 2);
      n2.set(this.heapNode);
      this.heapNode = n2;
      const k2 = new Float64Array(this.heapKey.length * 2);
      k2.set(this.heapKey);
      this.heapKey = k2;
    }
    let i = this.heapSize++;
    const hn = this.heapNode;
    const hk = this.heapKey;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (hk[p] <= key) break;
      hn[i] = hn[p];
      hk[i] = hk[p];
      i = p;
    }
    hn[i] = v;
    hk[i] = key;
  }

  private pop(): number {
    const hn = this.heapNode;
    const hk = this.heapKey;
    const top = hn[0];
    const n = --this.heapSize;
    const lastN = hn[n];
    const lastK = hk[n];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= n) break;
      if (c + 1 < n && hk[c + 1] < hk[c]) c++;
      if (hk[c] >= lastK) break;
      hn[i] = hn[c];
      hk[i] = hk[c];
      i = c;
    }
    hn[i] = lastN;
    hk[i] = lastK;
    return top;
  }

  route(src: number, dst: number, opt: RouteOptions): RouteResult {
    const t0 = performance.now();
    const rule = CLASS_RULES[opt.cls];
    const avoid = !!opt.avoidMotorway;
    const avoidToll = !!opt.avoidToll;
    const ts = opt.twostep && opt.twostep.size ? opt.twostep : undefined;
    const tsPenalty = opt.twostepPenalty ?? 60;
    const blocked = opt.blocked;
    const turns = opt.turns && opt.turns.size ? opt.turns : undefined;
    const segPenalty = opt.segPenalty;
    const mask = rule.mask;
    const cap = rule.capKmh;
    const vmax = this.vmax(mask, cap, avoid, avoidToll);
    const g = this.g;
    const { nodeLon, nodeLat, csrOffset, edgeTo, edgeLenDm, edgeFlags, edgeSpeed, edgeSeg } = g;
    const tLon = nodeLon[dst];
    const tLat = nodeLat[dst];
    const cosLat = Math.cos((tLat / 1e7) * (Math.PI / 180));
    const h = (v: number): number => {
      const dx = (nodeLon[v] - tLon) * cosLat;
      const dy = nodeLat[v] - tLat;
      return (Math.sqrt(dx * dx + dy * dy) * M_PER_E7) / vmax;
    };

    this.reset();
    this.gScore[src] = 0;
    this.pure[src] = 0;
    this.touch(src);
    this.push(src, h(src));
    let settled = 0;
    let found = false;
    while (this.heapSize > 0) {
      const u = this.pop();
      if (this.closed[u]) continue;
      this.closed[u] = 1;
      settled++;
      if (u === dst) {
        found = true;
        break;
      }
      const gu = this.gScore[u];
      const pu = this.pure[u];
      // 曲がる向きの規制（入ってきた区間で決まる）
      const tRules = turns && this.parentEdge[u] >= 0 ? turns.get(u) : undefined;
      const inSeg = tRules ? edgeSeg[this.parentEdge[u]] : -1;
      // 二段階右折の交差点に、決まった向きから入ったか（入ってきた節点から向きを測る）
      let tsIn = -1;
      const tsList = ts && this.parentNode[u] >= 0 ? ts.get(u) : undefined;
      if (tsList) {
        const b = nodeBearing(g, this.parentNode[u], u);
        if (tsList.some((x) => Math.abs((((b - x + 540) % 360) - 180)) <= 40)) tsIn = b;
      }
      for (let e = csrOffset[u], end = csrOffset[u + 1]; e < end; e++) {
        const f = edgeFlags[e];
        if (!(f & mask) || avoided(f, avoid, avoidToll) || (blocked && blocked[e])) continue;
        if (tRules && turnForbidden(tRules, inSeg, edgeSeg[e])) continue;
        const v = edgeTo[e];
        if (this.closed[v]) continue;
        const speed = Math.min(edgeSpeed[e], cap) / 3.6;
        let cost = edgeLenDm[e] / 10 / speed;
        if (tsIn >= 0 && isRightTurn(tsIn, nodeBearing(g, u, v))) cost += tsPenalty;
        const ng = gu + (segPenalty ? cost * segPenalty[edgeSeg[e]] : cost);
        if (ng < this.gScore[v]) {
          if (this.gScore[v] === Infinity) this.touch(v);
          this.gScore[v] = ng;
          this.pure[v] = pu + cost;
          this.parentEdge[v] = e;
          this.parentNode[v] = u;
          this.push(v, ng + h(v));
        }
      }
    }

    const nodes: number[] = [];
    const edges: number[] = [];
    let meters = 0;
    if (found) {
      for (let v = dst; v !== src; v = this.parentNode[v]) {
        nodes.push(v);
        const e = this.parentEdge[v];
        edges.push(e);
        meters += edgeLenDm[e] / 10;
      }
      nodes.push(src);
      nodes.reverse();
      edges.reverse();
    }
    return {
      found, nodes, edges, meters, settled,
      seconds: found ? this.pure[dst] : Infinity,
      ms: performance.now() - t0,
    };
  }

  /** src から通れる節点に印を付ける（速さを測るときに、つながった組だけを選ぶため）。 */
  reachable(src: number, cls: VehicleClass): Uint8Array {
    const { csrOffset, edgeTo, edgeFlags } = this.g;
    const mask = CLASS_RULES[cls].mask;
    const seen = new Uint8Array(this.g.nodeLon.length);
    const stack = [src];
    seen[src] = 1;
    while (stack.length) {
      const u = stack.pop() as number;
      for (let e = csrOffset[u], end = csrOffset[u + 1]; e < end; e++) {
        if (!(edgeFlags[e] & mask)) continue;
        const v = edgeTo[e];
        if (!seen[v]) {
          seen[v] = 1;
          stack.push(v);
        }
      }
    }
    return seen;
  }
}

/** 2 点の間のおよその距離（m）。 */
export function distanceM(g: Graph, a: number, b: number): number {
  const cosLat = Math.cos((g.nodeLat[a] / 1e7) * (Math.PI / 180));
  const dx = (g.nodeLon[a] - g.nodeLon[b]) * cosLat;
  const dy = g.nodeLat[a] - g.nodeLat[b];
  return Math.sqrt(dx * dx + dy * dy) * M_PER_E7;
}

/** 座標にいちばん近い節点（段階 0 は全部を見る。段階 3 で格子の索引にする）。 */
export function nearestNode(g: Graph, lon: number, lat: number, mask = F_MOPED | F_SMALL | F_MOTO): number {
  const x = Math.round(lon * 1e7);
  const y = Math.round(lat * 1e7);
  const cosLat = Math.cos(lat * (Math.PI / 180));
  let best = -1;
  let bestD = Infinity;
  const { nodeLon, nodeLat, csrOffset, edgeFlags } = g;
  for (let v = 0; v < nodeLon.length; v++) {
    let ok = false;
    for (let e = csrOffset[v], end = csrOffset[v + 1]; e < end; e++) {
      if (edgeFlags[e] & mask) {
        ok = true;
        break;
      }
    }
    if (!ok) continue;
    const dx = (nodeLon[v] - x) * cosLat;
    const dy = nodeLat[v] - y;
    const d = dx * dx + dy * dy;
    if (d < bestD) {
      bestD = d;
      best = v;
    }
  }
  return best;
}

