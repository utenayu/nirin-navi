// 信号機（data/pois/signals.json。pipeline/build_pois.py が OSM の highway=traffic_signals から作る）を道順に沿って数え、
// 「300メートル先、2つ目の信号を右です」と言えるようにする。
// 数え方: 道順の線から SIGNAL_ROUTE_M 以内の信号を拾い、道順に沿って SIGNAL_GROUP_M 以内のものは同じ交差点として 1 つに数える。
// 曲がる交差点そのものに信号がある（曲がる地点から SIGNAL_AT_M 以内）ときだけ、そこまでの数が 1〜SIGNAL_MAX_NO なら言う。
// OSM に載っていない信号があると数がずれるので、距離も一緒に言う。

export interface SignalsJson {
  version: string;
  signals: number[]; // [経度e5, 緯度e5, 経度e5, 緯度e5, …]
}

export const SIGNAL_ROUTE_M = 12;
export const SIGNAL_GROUP_M = 35;
export const SIGNAL_AT_M = 30;
export const SIGNAL_MAX_NO = 3;

const R = 6371008.8;
const RAD = Math.PI / 180;
const CELL = 0.002; // 格子の大きさ（度。約 200 m）

/** 信号機の点を格子に分けて持つ（道順の近くだけを速く探す）。 */
export class SignalIndex {
  readonly lon: Float64Array;
  readonly lat: Float64Array;
  private readonly grid = new Map<number, number[]>();

  constructor(d: SignalsJson) {
    const n = Math.floor(d.signals.length / 2);
    this.lon = new Float64Array(n);
    this.lat = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      this.lon[i] = d.signals[i * 2] / 1e5;
      this.lat[i] = d.signals[i * 2 + 1] / 1e5;
      const key = this.key(Math.floor(this.lon[i] / CELL), Math.floor(this.lat[i] / CELL));
      const list = this.grid.get(key);
      if (list) list.push(i);
      else this.grid.set(key, [i]);
    }
  }

  get size(): number {
    return this.lon.length;
  }

  private key(cx: number, cy: number): number {
    return cx * 100000 + cy;
  }

  /** 経度・緯度の四角に入る点の番号 */
  within(w: number, s: number, e: number, n: number): number[] {
    const out: number[] = [];
    for (let cx = Math.floor(w / CELL); cx <= Math.floor(e / CELL); cx++) {
      for (let cy = Math.floor(s / CELL); cy <= Math.floor(n / CELL); cy++) {
        const list = this.grid.get(this.key(cx, cy));
        if (!list) continue;
        for (const i of list) {
          if (this.lon[i] >= w && this.lon[i] <= e && this.lat[i] >= s && this.lat[i] <= n) out.push(i);
        }
      }
    }
    return out;
  }
}

/**
 * 道順の線（coords と累積距離 cum）に沿った信号の交差点の位置（始めからの距離 m、小さい順）。
 * 同じ交差点の点（道順に沿って SIGNAL_GROUP_M 以内）は、いちばん手前の位置 1 つにする。
 */
export function signalsAlong(coords: [number, number][], cum: number[], idx: SignalIndex): number[] {
  const hits: number[] = [];
  for (let i = 0; i + 1 < coords.length; i++) {
    const a = coords[i];
    const b = coords[i + 1];
    const kx = Math.cos(((a[1] + b[1]) / 2) * RAD) * RAD * R;
    const ky = RAD * R;
    const padLon = SIGNAL_ROUTE_M / kx;
    const padLat = SIGNAL_ROUTE_M / ky;
    const cand = idx.within(
      Math.min(a[0], b[0]) - padLon,
      Math.min(a[1], b[1]) - padLat,
      Math.max(a[0], b[0]) + padLon,
      Math.max(a[1], b[1]) + padLat,
    );
    if (!cand.length) continue;
    const dx = (b[0] - a[0]) * kx;
    const dy = (b[1] - a[1]) * ky;
    const l2 = dx * dx + dy * dy;
    for (const j of cand) {
      const px = (idx.lon[j] - a[0]) * kx;
      const py = (idx.lat[j] - a[1]) * ky;
      const t = l2 > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy) / l2)) : 0;
      if (Math.hypot(px - dx * t, py - dy * t) <= SIGNAL_ROUTE_M) hits.push(cum[i] + (cum[i + 1] - cum[i]) * t);
    }
  }
  hits.sort((x, y) => x - y);
  const out: number[] = [];
  let last = -Infinity;
  for (const h of hits) {
    if (h - last > SIGNAL_GROUP_M) out.push(h);
    last = h; // 続けて近い点がある間は同じ交差点（大きい交差点の向きごとの点）
  }
  return out;
}

/**
 * 今の位置（along）から曲がる地点（at）までに通る信号の数。曲がる交差点に信号が無い・数が 1〜SIGNAL_MAX_NO でない
 * ときは null（言わない）。sig は signalsAlong の結果。
 */
export function signalNo(sig: number[], along: number, at: number): number | null {
  let turn = -1;
  for (let i = 0; i < sig.length; i++) {
    if (Math.abs(sig[i] - at) <= SIGNAL_AT_M) {
      turn = i;
      break;
    }
    if (sig[i] > at + SIGNAL_AT_M) break;
  }
  if (turn < 0 || sig[turn] <= along) return null;
  let first = turn;
  while (first > 0 && sig[first - 1] > along) first--;
  const n = turn - first + 1;
  return n >= 1 && n <= SIGNAL_MAX_NO ? n : null;
}

/** 「次の信号を」「2つ目の信号を」 */
export function signalWord(n: number): string {
  return n === 1 ? '次の信号を' : `${n}つ目の信号を`;
}
