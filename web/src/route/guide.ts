// 走行中の案内: 経路から曲がる地点を取り出し、今の位置が経路のどこかを追い、外れたかを見て、話す言葉を決める。

import { CLASS_RULES, type VehicleClass } from './astar.ts';
import type { Graph } from './graph.ts';
import type { Plan } from './service.ts';

export type TurnKind = 'right' | 'left' | 'slightRight' | 'slightLeft' | 'uturn' | 'arrive';

export interface Maneuver {
  at: number; // 経路の始めからの距離（m）
  lon: number;
  lat: number;
  kind: TurnKind;
  twostep?: 'sure' | 'maybe'; // 原付一種の右折で、二段階右折になる交差点
}

/** 二段階右折の交差点（pipeline/jartic.py の twostep.json）。節点の番号 → 入り方の向き。 */
export interface TwoStepIndex {
  sure: Map<number, number[]>;
  maybe: Map<number, number[]>;
}

export const TURN_WORD: Record<TurnKind, string> = {
  right: '右',
  left: '左',
  slightRight: '斜め右',
  slightLeft: '斜め左',
  uturn: 'Uターン',
  arrive: '目的地',
};

const R = 6371008.8;
const RAD = Math.PI / 180;

export function dist(a: [number, number], b: [number, number]): number {
  const kx = Math.cos(((a[1] + b[1]) / 2) * RAD);
  return Math.hypot((b[0] - a[0]) * kx, b[1] - a[1]) * RAD * R;
}

export function bearing(a: [number, number], b: [number, number]): number {
  const kx = Math.cos(((a[1] + b[1]) / 2) * RAD);
  return (Math.atan2((b[0] - a[0]) * kx, b[1] - a[1]) / RAD + 360) % 360;
}

/** b - a を -180〜180 に（正は右回り）。 */
export function turnAngle(a: number, b: number): number {
  return ((b - a + 540) % 360) - 180;
}

/** 線の始めからの累積距離。 */
export function cumulative(coords: [number, number][]): number[] {
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + dist(coords[i - 1], coords[i]));
  return cum;
}

/** 線の上で、始めから d m の点。 */
export function pointAt(coords: [number, number][], cum: number[], d: number): [number, number] {
  if (d <= 0) return coords[0];
  if (d >= cum[cum.length - 1]) return coords[coords.length - 1];
  let lo = 0;
  let hi = cum.length - 1;
  while (hi - lo > 1) {
    const m = (lo + hi) >> 1;
    if (cum[m] <= d) lo = m;
    else hi = m;
  }
  const t = (d - cum[lo]) / Math.max(1e-9, cum[hi] - cum[lo]);
  return [coords[lo][0] + (coords[hi][0] - coords[lo][0]) * t, coords[lo][1] + (coords[hi][1] - coords[lo][1]) * t];
}

function kindOf(angle: number): TurnKind | null {
  const a = Math.abs(angle);
  if (a < 25) return null;
  if (a >= 150) return 'uturn';
  if (a < 55) return angle > 0 ? 'slightRight' : 'slightLeft';
  return angle > 0 ? 'right' : 'left';
}

/**
 * 曲がる地点を取り出す。分かれ道（前の道に戻る以外に出口が 2 つ以上）で 25° 以上曲がる所と、目的地。
 * 向きは節点の 20 m 手前と 20 m 先の点で測る（形の細かい揺れを拾わない）。
 */
export function maneuvers(g: Graph, plan: Plan, cls: VehicleClass, ts?: TwoStepIndex): Maneuver[] {
  const { coords, nodeAt } = plan;
  const nodes = plan.result.nodes;
  const cum = cumulative(coords);
  const mask = CLASS_RULES[cls].mask;
  const out: Maneuver[] = [];
  // 走行中に探し直した経路（向きつきで探した）は、今の位置から入る最初の交差点でも曲がるかを見る。
  // 出発のときは、今の位置から道へ出る線の向きに意味が無いので見ない
  const first = plan.heading != null && nodes.length > 1 && cum[nodeAt[0]] >= 10 ? 0 : 1;
  for (let k = first; k < nodes.length - 1; k++) {
    const v = nodes[k];
    let exits = 0;
    for (let e = g.csrOffset[v]; e < g.csrOffset[v + 1]; e++) {
      if (g.edgeFlags[e] & mask && (k === 0 || g.edgeTo[e] !== nodes[k - 1])) exits++;
    }
    if (k === 0) exits--; // 入ってきた道（どの辺かは分からない）を除く
    if (exits < 2) continue;
    const at = cum[nodeAt[k]];
    const p = coords[nodeAt[k]];
    const inB = bearing(pointAt(coords, cum, at - 20), p);
    const outB = bearing(p, pointAt(coords, cum, at + 20));
    const angle = turnAngle(inB, outB);
    const kind = kindOf(angle);
    if (!kind) continue;
    const m: Maneuver = { at, lon: p[0], lat: p[1], kind };
    if (cls === 'moped' && ts && (kind === 'right' || kind === 'slightRight')) {
      const near = (list?: number[]) => !!list?.some((b) => Math.abs(turnAngle(b, inB)) <= 40);
      if (near(ts.sure.get(v))) m.twostep = 'sure';
      else if (near(ts.maybe.get(v))) m.twostep = 'maybe';
    }
    // 前の曲がる地点から MERGE_M 以内（中央分離帯のある道を横切るなど）は 1 つにまとめ、向きを測り直す
    const prev = out[out.length - 1];
    if (prev && at - prev.at < MERGE_M) {
      const a2 = turnAngle(bearing(pointAt(coords, cum, prev.at - 20), [prev.lon, prev.lat]), outB);
      const k2 = kindOf(a2);
      if (!k2) {
        out.pop(); // 曲がって戻った（ずれただけ）
      } else {
        prev.kind = k2;
        prev.twostep = k2 === 'right' || k2 === 'slightRight' ? (prev.twostep ?? m.twostep) : undefined;
        if (!prev.twostep) delete prev.twostep;
      }
      continue;
    }
    out.push(m);
  }
  const end = coords[coords.length - 1];
  out.push({ at: cum[cum.length - 1], lon: end[0], lat: end[1], kind: 'arrive' });
  return out;
}

export interface GuideState {
  along: number; // 経路の始めからの距離（m）
  lateral: number; // 経路からの横のずれ（m）
  offRoute: boolean;
  arrived: boolean;
  next: Maneuver | null;
  toNext: number; // 次の地点まで（m）
  remaining: number; // 目的地まで（m）
  remainingSec: number;
}

export interface Speech {
  text: string;
  urgent: boolean;
}

/** 距離の言い方（50 m 単位、1 km 以上は 0.5 km 単位）。 */
export function distancePhrase(m: number): string {
  if (m >= 1000) {
    const k = Math.round(m / 500) / 2;
    return `${k}キロ先`;
  }
  return `${Math.max(50, Math.round(m / 50) * 50)}メートル先`;
}

function turnPhrase(m: Maneuver): string {
  if (m.kind === 'arrive') return '目的地です';
  const base = m.kind === 'uturn' ? 'Uターンです' : `${TURN_WORD[m.kind]}です`;
  if (m.twostep === 'sure') return `${TURN_WORD[m.kind]}、二段階右折です`;
  if (m.twostep === 'maybe') return `${TURN_WORD[m.kind]}です。二段階右折の標識に注意してください`;
  return base;
}

const MERGE_M = 30; // これより近い曲がる地点は 1 つにまとめる
const THEN_M = 80; // 直前の案内で「その先」と続けて言う近さ
const OFF_ROUTE_M = 35; // これより離れたら外れたと見る（GPS の誤差が大きいときは広げる）
const OFF_ROUTE_ROUGH_M = 80; // 線の形がまだ無い（交差点を直線で結んだ）経路のとき
const OFF_ROUTE_COUNT = 3; // 続けてこの回数離れたら外れた（1 秒ごとの位置で約 3 秒）

export class Guide {
  readonly plan: Plan;
  readonly items: Maneuver[];
  private readonly cum: number[];
  private readonly total: number;
  private readonly offM: number;
  private idx = 0; // 今いる線の区間
  private offCount = 0;
  private said = new Map<number, Set<string>>(); // 地点の番号 → 話した段（far / near）
  private arrivedSaid = false;

  constructor(plan: Plan, items: Maneuver[]) {
    this.plan = plan;
    this.items = items;
    this.cum = cumulative(plan.coords);
    this.total = this.cum[this.cum.length - 1];
    this.offM = plan.detailed ? OFF_ROUTE_M : OFF_ROUTE_ROUGH_M;
  }

  /**
   * 前の案内で話した段を、同じ地点（30 m 以内・同じ曲がり方）へ引き継ぐ。
   * 線の形を読んで描き直したときや探し直したときに、同じ案内をくり返さないため。
   */
  inherit(old: Guide): void {
    for (const [i, done] of old.said) {
      const m = old.items[i];
      const j = this.items.findIndex((n) => n.kind === m.kind && dist([n.lon, n.lat], [m.lon, m.lat]) < 30);
      if (j >= 0) this.said.set(j, new Set(done));
    }
    this.arrivedSaid ||= old.arrivedSaid;
  }

  /** 位置を線に合わせる。前の位置の近く（少し後ろ〜先）から探し、見つからなければ全体から。 */
  private snap(lon: number, lat: number): { along: number; lateral: number; idx: number } {
    const c = this.plan.coords;
    const kx = Math.cos(lat * RAD) * RAD * R;
    const ky = RAD * R;
    const best = { along: 0, lateral: Infinity, idx: 0 };
    const scan = (from: number, to: number) => {
      for (let i = Math.max(0, from); i < Math.min(c.length - 1, to); i++) {
        const ax = (c[i][0] - lon) * kx;
        const ay = (c[i][1] - lat) * ky;
        const bx = (c[i + 1][0] - lon) * kx;
        const by = (c[i + 1][1] - lat) * ky;
        const dx = bx - ax;
        const dy = by - ay;
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / l2)) : 0;
        const d = Math.hypot(ax + dx * t, ay + dy * t);
        if (d < best.lateral) {
          best.lateral = d;
          best.idx = i;
          best.along = this.cum[i] + (this.cum[i + 1] - this.cum[i]) * t;
        }
      }
    };
    scan(this.idx - 3, this.idx + 400);
    if (best.lateral > this.offM) scan(0, c.length);
    return best;
  }

  update(lon: number, lat: number, accuracy: number, speedKmh: number | null): { state: GuideState; speeches: Speech[] } {
    const s = this.snap(lon, lat);
    this.idx = s.idx;
    const limit = Math.max(this.offM, accuracy * 1.5);
    this.offCount = s.lateral > limit ? this.offCount + 1 : 0;
    const offRoute = this.offCount >= OFF_ROUTE_COUNT;
    const remaining = Math.max(0, this.total - s.along);
    const next = this.items.find((m) => m.at > s.along + 5) ?? null;
    const toNext = next ? next.at - s.along : 0;
    const arrived = remaining < 20 || (next?.kind === 'arrive' && toNext < 20);
    const speeches: Speech[] = [];
    if (!offRoute && next) {
      const i = this.items.indexOf(next);
      const done = this.said.get(i) ?? new Set<string>();
      const v = Math.max(5, (speedKmh ?? 20) / 3.6);
      const near = Math.max(40, v * 6); // 約 6 秒前
      const far = Math.max(300, v * 20); // 約 20 秒前（遅いときは 300 m）
      if (next.kind === 'arrive') {
        if (toNext <= Math.max(80, v * 8) && !done.has('near') && !arrived) {
          speeches.push({ text: 'まもなく目的地です', urgent: false });
          done.add('near');
        }
      } else if (toNext <= near && !done.has('near')) {
        // すぐ先（THEN_M 以内）に次の曲がる地点があれば続けて言い、そちらの予告は省く
        const then = this.items[i + 1];
        const thenText = then && then.kind !== 'arrive' && then.at - next.at < THEN_M ? `。その先、${turnPhrase(then)}` : '';
        speeches.push({ text: `まもなく、${turnPhrase(next)}${thenText}`, urgent: true });
        done.add('near');
        done.add('far');
        if (thenText) {
          const d2 = this.said.get(i + 1) ?? new Set<string>();
          d2.add('far');
          this.said.set(i + 1, d2);
        }
      } else if (toNext <= far && toNext > near * 2 && !done.has('far')) {
        speeches.push({ text: `${distancePhrase(toNext)}、${turnPhrase(next)}`, urgent: false });
        done.add('far');
      }
      this.said.set(i, done);
    }
    if (arrived && !this.arrivedSaid) {
      this.arrivedSaid = true;
      speeches.push({ text: '目的地に着きました。案内を終わります', urgent: true });
    }
    const remainingSec = this.total > 0 ? (this.plan.seconds * remaining) / this.total : 0;
    return {
      state: { along: s.along, lateral: s.lateral, offRoute, arrived, next, toNext, remaining, remainingSec },
      speeches,
    };
  }
}

/** twostep.json を節点の番号の表にする。道路網と番号が合わない（座標が 2 m 以上ずれる）ものは捨てる。 */
export function twoStepIndex(g: Graph, nodes: [number, number, number, number[], number[]][]): { index: TwoStepIndex; mismatched: number } {
  const index: TwoStepIndex = { sure: new Map(), maybe: new Map() };
  let mismatched = 0;
  for (const [n, lon, lat, sure, maybe] of nodes) {
    if (n >= g.nodeLon.length || Math.abs(g.nodeLon[n] / 1e7 - lon) > 2e-5 || Math.abs(g.nodeLat[n] / 1e7 - lat) > 2e-5) {
      mismatched++;
      continue;
    }
    if (sure.length) index.sure.set(n, sure);
    if (maybe.length) index.maybe.set(n, maybe);
  }
  return { index, mismatched };
}
