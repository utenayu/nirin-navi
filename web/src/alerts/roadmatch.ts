// 道路網で「今どの区間を、どちら向きに走っているか」を見分け、逆走・進入禁止を区間の規制から決める。
// 線との距離だけで判定すると、中央分離帯のある道路で反対車線（8〜15 m 隣）の一方通行を拾って誤報が出た
// （2026-12-10 の模擬走行で確認）。区間は形（shape）で測るので、線の形を読んでから作る。

import { F_MOTORWAY, F_REVERSED, type Graph } from '../route/graph.ts';
import type { Alert } from './engine.ts';

const R_EARTH = 6371008.8;
const RAD = Math.PI / 180;
const CELL = 20000; // 升の大きさ（1e-7 度。約 0.002 度＝ 180〜220 m）
const ALIGN = 40; // 区間の向きと進む向きがそろうとみる角度（度）
const STRAIGHT = 35; // 前方へまっすぐ続くとみる角度（度）
const PENALTY_OSM_ONEWAY = 8; // OSM で逆向きの一方通行の区間は、この m だけ遠いものとして比べる
const BONUS_CONTINUE = 6; // 前に見分けた区間（とつながる区間）は、この m だけ近いものとして比べる

export interface Match {
  seg: number;
  dir: 1 | -1; // 1 = 形の順（seg_first → seg_last）に走っている
  dist: number; // 区間までの距離（m）
  remain: number; // 進む向きで、区間の終わりまでの距離（m）
}

function angle(a: number, b: number): number {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}

export class RoadMatcher {
  private readonly g: Graph;
  private segA!: Uint32Array; // 形の順の始めの節点
  private segB!: Uint32Array; // 形の順の終わりの節点
  private osm!: Uint8Array; // 1 = 形の順の辺がある・2 = 逆順の辺がある（OSM で通れる向き）
  private mway!: Uint8Array; // 1 = 高速道路・自動車専用道路の区間
  private nodeOff!: Uint32Array; // 節点 → その節点に付く区間（＋は始め、－は終わり。区間番号＋1）
  private nodeSegs!: Int32Array;
  private x0 = 0;
  private y0 = 0;
  private nx = 0;
  private ny = 0;
  private cellOff!: Uint32Array;
  private cellSegs!: Uint32Array;
  private stamp!: Uint32Array;
  private tick = 0;
  private prev: Match | null = null;
  /** create で作ったときの全体の時間と、処理を返さずに続いた最長の時間（ms）。 */
  buildStats = { totalMs: 0, maxBlockMs: 0 };

  /** 一度に作る（試験用。画面では create で、処理を返しながら作る）。 */
  constructor(g: Graph, deferred = false) {
    if (!g.shapeLon.length) throw new Error('線の形がまだ読まれていません');
    this.g = g;
    if (!deferred) for (const _ of this.build());
  }

  /** 画面を止めないように、約 budget ms ごとに処理を返しながら作る（iPhone では一度に作ると数秒止まるおそれ）。 */
  static async create(g: Graph, budget = 12): Promise<RoadMatcher> {
    const rm = new RoadMatcher(g, true);
    const t0 = performance.now();
    let t = t0;
    let prevYield = t0;
    for (const _ of rm.build()) {
      const now = performance.now();
      rm.buildStats.maxBlockMs = Math.max(rm.buildStats.maxBlockMs, now - prevYield);
      prevYield = now;
      if (now - t > budget) {
        await new Promise((r) => setTimeout(r, 0));
        t = prevYield = performance.now();
      }
    }
    rm.buildStats.maxBlockMs = Math.max(rm.buildStats.maxBlockMs, performance.now() - prevYield);
    rm.buildStats.totalMs = performance.now() - t0;
    return rm;
  }

  private *build(): Generator<void> {
    const g = this.g;
    const nSeg = g.segFirst.length;
    const nNode = g.nodeLon.length;
    this.segA = new Uint32Array(nSeg);
    this.segB = new Uint32Array(nSeg);
    this.osm = new Uint8Array(nSeg);
    this.mway = new Uint8Array(nSeg);
    for (let u = 0; u < nNode; u++) {
      if ((u & 8191) === 0) yield;
      for (let e = g.csrOffset[u]; e < g.csrOffset[u + 1]; e++) {
        const s = g.edgeSeg[e];
        const v = g.edgeTo[e];
        if (g.edgeFlags[e] & F_MOTORWAY) this.mway[s] = 1;
        if (g.edgeFlags[e] & F_REVERSED) {
          this.segA[s] = v;
          this.segB[s] = u;
          this.osm[s] |= 2;
        } else {
          this.segA[s] = u;
          this.segB[s] = v;
          this.osm[s] |= 1;
        }
      }
    }
    // 節点ごとの区間（向きを問わない）
    const cnt = new Uint32Array(nNode + 1);
    for (let s = 0; s < nSeg; s++) {
      if ((s & 65535) === 0) yield;
      if (!this.osm[s]) continue;
      cnt[this.segA[s]]++;
      cnt[this.segB[s]]++;
    }
    yield;
    this.nodeOff = new Uint32Array(nNode + 1);
    for (let i = 0; i < nNode; i++) this.nodeOff[i + 1] = this.nodeOff[i] + cnt[i];
    this.nodeSegs = new Int32Array(this.nodeOff[nNode]);
    const fill = this.nodeOff.slice(0, nNode);
    for (let s = 0; s < nSeg; s++) {
      if ((s & 65535) === 0) yield;
      if (!this.osm[s]) continue;
      this.nodeSegs[fill[this.segA[s]]++] = s + 1;
      this.nodeSegs[fill[this.segB[s]]++] = -(s + 1);
    }
    yield;
    // 升の索引（区間の小片の外枠が掛かる升に区間を入れる）
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < g.shapeLon.length; i++) {
      if ((i & 131071) === 0) yield;
      const x = g.shapeLon[i];
      const y = g.shapeLat[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    yield;
    this.x0 = minX;
    this.y0 = minY;
    this.nx = Math.floor((maxX - minX) / CELL) + 1;
    this.ny = Math.floor((maxY - minY) / CELL) + 1;
    const nCell = this.nx * this.ny;
    const last = new Int32Array(nCell);
    const cc = new Uint32Array(nCell + 1);
    const nx = this.nx;
    const osm = this.osm;
    function* each(fn: (cell: number, s: number) => void): Generator<void> {
      last.fill(-1);
      for (let s = 0; s < nSeg; s++) {
        if ((s & 4095) === 0) yield;
        if (!osm[s]) continue;
        for (let i = g.segFirst[s]; i < g.segLast[s]; i++) {
          const ax = Math.floor((g.shapeLon[i] - minX) / CELL);
          const bx = Math.floor((g.shapeLon[i + 1] - minX) / CELL);
          const ay = Math.floor((g.shapeLat[i] - minY) / CELL);
          const by = Math.floor((g.shapeLat[i + 1] - minY) / CELL);
          for (let cx = Math.min(ax, bx); cx <= Math.max(ax, bx); cx++) {
            for (let cy = Math.min(ay, by); cy <= Math.max(ay, by); cy++) {
              const c = cy * nx + cx;
              if (last[c] === s) continue;
              last[c] = s;
              fn(c, s);
            }
          }
        }
      }
    }
    yield* each((c) => cc[c]++);
    this.cellOff = new Uint32Array(nCell + 1);
    for (let i = 0; i < nCell; i++) {
      if ((i & 131071) === 0) yield;
      this.cellOff[i + 1] = this.cellOff[i] + cc[i];
    }
    this.cellSegs = new Uint32Array(this.cellOff[nCell]);
    const pos = this.cellOff.slice(0, nCell);
    const cellSegs = this.cellSegs;
    yield* each((c, s) => {
      cellSegs[pos[c]++] = s;
    });
    this.stamp = new Uint32Array(nSeg);
  }

  /** 区間の長さ（m）。 */
  private segLen(s: number): number {
    const g = this.g;
    let len = 0;
    for (let i = g.segFirst[s]; i < g.segLast[s]; i++) {
      const kx = Math.cos((g.shapeLat[i] / 1e7) * RAD);
      len += Math.hypot((g.shapeLon[i + 1] - g.shapeLon[i]) * kx, g.shapeLat[i + 1] - g.shapeLat[i]) * 1e-7 * RAD * R_EARTH;
    }
    return len;
  }

  /** 区間 s を dir の向きに走るとき、節点 node を出る（入る）向き。atStart は node から出るときの向き。 */
  private endBearing(s: number, dir: 1 | -1, atStart: boolean): number {
    const g = this.g;
    const a = g.segFirst[s];
    const b = g.segLast[s];
    // 走る向きで並べた最初の小片（atStart）または最後の小片
    let i: number, j: number;
    if (dir > 0) [i, j] = atStart ? [a, a + 1] : [b - 1, b];
    else [i, j] = atStart ? [b, b - 1] : [a + 1, a];
    const kx = Math.cos((g.shapeLat[i] / 1e7) * RAD);
    return (Math.atan2((g.shapeLon[j] - g.shapeLon[i]) * kx, g.shapeLat[j] - g.shapeLat[i]) / RAD + 360) % 360;
  }

  private connected(a: number, b: number): boolean {
    if (a === b) return true;
    const ends = [this.segA[a], this.segB[a]];
    return ends.includes(this.segA[b]) || ends.includes(this.segB[b]);
  }

  /** 位置と進む向きから、走っている区間を見分ける。止まっている（向きなし）ときは前の結果を使う。 */
  /** 区間が高速道路・自動車専用道路か（高架の下の一般道と見分ける）。 */
  isMotorway(seg: number): boolean {
    return this.mway[seg] === 1;
  }

  match(lon: number, lat: number, heading: number | null, accuracy: number): Match | null {
    if (heading === null) return this.prev;
    const g = this.g;
    const r = Math.min(40, Math.max(15, accuracy));
    const x = lon * 1e7;
    const y = lat * 1e7;
    const kx = Math.cos(lat * RAD);
    const m1e7 = 1e-7 * RAD * R_EARTH; // 1e-7 度あたりの m（緯度）
    const rCells = Math.ceil(r / m1e7 / CELL / Math.min(1, kx)) ;
    const cx0 = Math.floor((x - this.x0) / CELL);
    const cy0 = Math.floor((y - this.y0) / CELL);
    this.tick++;
    let best: Match | null = null;
    let bestScore = Infinity;
    for (let cx = cx0 - rCells; cx <= cx0 + rCells; cx++) {
      if (cx < 0 || cx >= this.nx) continue;
      for (let cy = cy0 - rCells; cy <= cy0 + rCells; cy++) {
        if (cy < 0 || cy >= this.ny) continue;
        const c = cy * this.nx + cx;
        for (let k = this.cellOff[c]; k < this.cellOff[c + 1]; k++) {
          const s = this.cellSegs[k];
          if (this.stamp[s] === this.tick) continue;
          this.stamp[s] = this.tick;
          // いちばん近い小片
          let dMin = Infinity;
          let brg = 0;
          let at = 0; // 形の順で、始めからいちばん近い点までの距離
          let acc = 0;
          for (let i = g.segFirst[s]; i < g.segLast[s]; i++) {
            const ax = (g.shapeLon[i] - x) * kx * m1e7;
            const ay = (g.shapeLat[i] - y) * m1e7;
            const bx = (g.shapeLon[i + 1] - x) * kx * m1e7;
            const by = (g.shapeLat[i + 1] - y) * m1e7;
            const dx = bx - ax;
            const dy = by - ay;
            const l2 = dx * dx + dy * dy;
            const l = Math.sqrt(l2);
            const t = l2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / l2)) : 0;
            const d = Math.hypot(ax + dx * t, ay + dy * t);
            if (d < dMin && l > 0) {
              dMin = d;
              brg = (Math.atan2(dx, dy) / RAD + 360) % 360;
              at = acc + l * t;
            }
            acc += l;
          }
          if (dMin > r) continue;
          let dir: 1 | -1;
          if (angle(brg, heading) <= ALIGN) dir = 1;
          else if (angle(brg, heading) >= 180 - ALIGN) dir = -1;
          else continue;
          let score = dMin;
          if (!(this.osm[s] & (dir > 0 ? 1 : 2))) score += PENALTY_OSM_ONEWAY;
          if (this.prev && this.connected(this.prev.seg, s)) score -= BONUS_CONTINUE;
          if (score < bestScore) {
            bestScore = score;
            best = { seg: s, dir, dist: dMin, remain: dir > 0 ? acc - at : at };
          }
        }
      }
    }
    this.prev = best;
    return best;
  }

  /**
   * 見分けた区間と規制の表（segmentBits）から、逆走・進入禁止を決める。
   * 進入禁止は、前方 ahead m 以内へまっすぐ（35° 以内）続く区間が、その向きに通れないとき。
   */
  alerts(m: Match | null, bits: Uint8Array, ahead = 40): Alert[] {
    if (!m) return [];
    const out: Alert[] = [];
    const bit = (s: number, dir: 1 | -1) => (s < bits.length ? bits[s] & (dir > 0 ? 1 : 2) : 0);
    if (bit(m.seg, m.dir)) {
      out.push({ id: `seg:${m.seg}`, kind: 'wrongway', dist: 0 });
      return out;
    }
    let s = m.seg;
    let dir = m.dir;
    let dist = m.remain;
    for (let step = 0; step < 6 && dist <= ahead; step++) {
      const node = dir > 0 ? this.segB[s] : this.segA[s];
      const inB = this.endBearing(s, dir, false);
      let next = -1;
      let nextDir: 1 | -1 = 1;
      let bestTurn = Infinity;
      for (let k = this.nodeOff[node]; k < this.nodeOff[node + 1]; k++) {
        const v = this.nodeSegs[k];
        const t = Math.abs(v) - 1;
        if (t === s) continue;
        const d: 1 | -1 = v > 0 ? 1 : -1; // 節点が始めなら形の順に出る
        const turn = angle(inB, this.endBearing(t, d, true));
        if (turn < bestTurn) {
          bestTurn = turn;
          next = t;
          nextDir = d;
        }
      }
      if (next < 0 || bestTurn > STRAIGHT) break;
      if (bit(next, nextDir)) {
        out.push({ id: `seg:${next}`, kind: 'noentry', dist });
        break;
      }
      s = next;
      dir = nextDir;
      dist += this.segLen(s);
    }
    return out;
  }

  /** 前の結果を忘れる（区分を変えたときなど）。 */
  reset(): void {
    this.prev = null;
  }
}
