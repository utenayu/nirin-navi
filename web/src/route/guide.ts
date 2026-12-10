// 走行中の案内: 経路から曲がる地点を取り出し、今の位置が経路のどこかを追い、外れたかを見て、話す言葉を決める。

import { CLASS_RULES, type VehicleClass } from './astar.ts';
import { isLinkClass, roadClass, type Graph } from './graph.ts';
import { isHighwayEdge, type MotorwayIndex, type MotorwayProfile } from './motorway.ts';
import type { Plan } from './service.ts';
import { signalNo, signalWord } from './signals.ts';

export type TurnKind = 'right' | 'left' | 'slightRight' | 'slightLeft' | 'uturn' | 'arrive' | 'via';

export interface Maneuver {
  at: number; // 経路の始めからの距離（m）
  lon: number;
  lat: number;
  kind: TurnKind;
  twostep?: 'sure' | 'maybe'; // 原付一種の右折で、二段階右折になる交差点
  hw?: 'enter' | 'exit' | 'jct'; // 高速・有料道路の入口・出口・ジャンクション
  name?: string; // インター・JCT の名前（○○IC）
  road?: string; // 入る道の名前（東名高速道路）
  dest?: string; // 方面
  // 寄る車線（右折は右・左折は左の車線。道路交通法 34 条）: multi＝片側 2 車線以上、shinpou＝手前に進行方向別の車線
  lane?: 'multi' | 'shinpou';
}

/** 交差点への入り方ごとの車線の印（pipeline/jartic.py の lanes.json）。節点の番号 → [入り方の向き, 印]。印 1＝片側 2 車線以上、2＝進行方向別 */
export type LaneIndex = Map<number, [number, number][]>;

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
  via: '経由地',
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
/**
 * 入口の近く（1.5 km 以内）のインターの名前（入口には OSM の motorway_junction が無いことが多い）。
 * 近くの別の出口の名前（「高辻出口」）は「出口」を外し、「IC」「入口」の付く名前を先にする（2026-12-11 の実データ）
 */
function nearIc(g: Graph, mw: MotorwayIndex, v: number): string | undefined {
  let best: { name: string; d: number; ic: boolean } | null = null;
  for (const [u, j] of mw.junction) {
    if (!j.name || /JCT|ジャンクション/.test(j.name)) continue;
    const d = dist([g.nodeLon[u] / 1e7, g.nodeLat[u] / 1e7], [g.nodeLon[v] / 1e7, g.nodeLat[v] / 1e7]);
    if (d > 1500) continue;
    const ic = /IC|入口|インター/.test(j.name);
    if (!best || (ic && !best.ic) || (ic === best.ic && d < best.d)) best = { name: j.name, d, ic };
  }
  return best ? best.name.replace(/出口$/, '') : undefined;
}

/** 方面の字（番号だけの destination:ref「155」は「国道155号」） */
function destWord(s: string | undefined): string | undefined {
  if (!s) return undefined;
  return s.split('・').map((p) => (/^\d+$/.test(p) ? `国道${p}号` : p)).join('・');
}

/** 節点 k（経路の k 番目）での高速・有料道路の出入り。無ければ null */
function highwayAt(g: Graph, plan: Plan, k: number, mw?: MotorwayIndex | null): Pick<Maneuver, 'hw' | 'name' | 'road' | 'dest'> | null {
  const { nodes, edges } = plan.result;
  if (k < 1 || k >= edges.length) return null;
  const fIn = g.edgeFlags[edges[k - 1]];
  const fOut = g.edgeFlags[edges[k]];
  const seg = (e: number) => g.edgeSeg[e];
  // その先のランプ・高速をたどって、方面と道の名前を探す
  const ahead = (from: number) => {
    let dest: string | undefined;
    let road: string | undefined;
    let main = false;
    for (let j = from; j < edges.length && isHighwayEdge(g.edgeFlags[edges[j]]); j++) {
      const c = roadClass(g.edgeFlags[edges[j]]);
      dest ??= mw?.segDest.get(seg(edges[j])) || undefined;
      if (!isLinkClass(c)) {
        main = true;
        road ??= mw?.segName.get(seg(edges[j])) || undefined;
        if (road) break;
      }
    }
    return { dest, road, main };
  };
  if (!isHighwayEdge(fIn) && isHighwayEdge(fOut)) {
    const a = ahead(k);
    return { hw: 'enter', name: mw ? nearIc(g, mw, nodes[k]) : undefined, road: a.road, dest: destWord(a.dest) };
  }
  if (isHighwayEdge(fIn) && !isLinkClass(roadClass(fIn)) && isLinkClass(roadClass(fOut))) {
    // 本線からランプへ。その先でまた本線に入れば JCT、入らなければ出口
    const a = ahead(k);
    const j = mw?.junction.get(nodes[k]);
    let main = false;
    for (let i = k; i < edges.length && isHighwayEdge(g.edgeFlags[edges[i]]); i++) {
      if (!isLinkClass(roadClass(g.edgeFlags[edges[i]]))) main = true;
    }
    return { hw: main ? 'jct' : 'exit', name: j?.name || undefined, road: main ? a.road : undefined, dest: destWord(a.dest) };
  }
  return null;
}

export function maneuvers(
  g: Graph,
  plan: Plan,
  cls: VehicleClass,
  ts?: TwoStepIndex,
  mw?: MotorwayIndex | null,
  lanes?: LaneIndex | null,
): Maneuver[] {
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
    const hw = highwayAt(g, plan, k, mw);
    if (exits < 2 && !hw) continue;
    const at = cum[nodeAt[k]];
    const p = coords[nodeAt[k]];
    const inB = bearing(pointAt(coords, cum, at - 20), p);
    const outB = bearing(p, pointAt(coords, cum, at + 20));
    const angle = turnAngle(inB, outB);
    // 高速の出入りは、道の形でほとんど曲がらなくても地点にする（分かれる向きで左・右）
    const kind = kindOf(angle) ?? (hw ? (angle < 0 ? 'slightLeft' : 'slightRight') : null);
    if (!kind) continue;
    const m: Maneuver = { at, lon: p[0], lat: p[1], kind };
    if (hw) {
      m.hw = hw.hw;
      if (hw.name) m.name = hw.name;
      if (hw.road) m.road = hw.road;
      if (hw.dest) m.dest = hw.dest;
    }
    if (cls === 'moped' && ts && (kind === 'right' || kind === 'slightRight')) {
      const near = (list?: number[]) => !!list?.some((b) => Math.abs(turnAngle(b, inB)) <= 40);
      if (near(ts.sure.get(v))) m.twostep = 'sure';
      else if (near(ts.maybe.get(v))) m.twostep = 'maybe';
    }
    // 寄る車線。原付一種の二段階右折（かもしれないも）は左端のまま曲がるので言わない（34 条 5 項・35 条 1 項）。
    // 原付一種で二段階右折の表が無いときは、右折では言わない
    if (lanes && !hw && !m.twostep && (kind === 'left' || (kind === 'right' && (cls !== 'moped' || ts)))) {
      let f = 0;
      for (const [b, fl] of lanes.get(v) ?? []) if (Math.abs(turnAngle(b, inB)) <= 40) f |= fl;
      if (f & 2) m.lane = 'shinpou';
      else if (f & 1) m.lane = 'multi';
    }
    // 前の曲がる地点から MERGE_M 以内（中央分離帯のある道を横切るなど）は 1 つにまとめ、向きを測り直す
    const prev = out[out.length - 1];
    if (prev && at - prev.at < MERGE_M) {
      const a2 = turnAngle(bearing(pointAt(coords, cum, prev.at - 20), [prev.lon, prev.lat]), outB);
      const k2 = kindOf(a2);
      if (m.hw && !prev.hw) {
        // 高速の出入りは残す（入口の手前の交差点と重なったときは、高速の案内を優先する）
        Object.assign(prev, { kind: k2 ?? m.kind, hw: m.hw, name: m.name, road: m.road, dest: m.dest, at: m.at, lon: m.lon, lat: m.lat });
        for (const key of ['name', 'road', 'dest'] as const) if (prev[key] === undefined) delete prev[key];
      } else if (!k2) {
        if (!prev.hw) out.pop(); // 曲がって戻った（ずれただけ）
      } else {
        prev.kind = k2;
        prev.twostep = k2 === 'right' || k2 === 'slightRight' ? (prev.twostep ?? m.twostep) : undefined;
        if (!prev.twostep) delete prev.twostep;
        // 寄る車線は最初の交差点の入り方のもの。曲がり方が変わって左・右でなくなった・二段階右折になったら言わない
        if (prev.lane && ((k2 !== 'right' && k2 !== 'left') || prev.twostep)) delete prev.lane;
      }
      continue;
    }
    out.push(m);
  }
  const end = coords[coords.length - 1];
  // 経由地（経由地の近くの節点）。同じ所で曲がるときは経由地を先に置く（「まもなく経由地、○○です。その先、右です」）
  for (const via of plan.vias ?? []) {
    const i = nodeAt[via.k];
    if (i === undefined) continue;
    const m: Maneuver = { at: cum[i], lon: coords[i][0], lat: coords[i][1], kind: 'via', name: via.label };
    const j = out.findIndex((x) => x.at >= m.at);
    out.splice(j < 0 ? out.length : j, 0, m);
  }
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
  viasPassed: number; // この経路の経由地のうち通り過ぎた数
  signalNo: number | null; // 次の曲がる交差点が何個目の信号か（1〜3。言えないときは null）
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

/** 左・右（斜めも左・右と言う。高速の出口の側など） */
const SIDE: Record<TurnKind, string> = { right: '右', left: '左', slightRight: '右', slightLeft: '左', uturn: '', arrive: '', via: '' };

/** 曲がり方の言い方。signal を渡すと「2つ目の信号を右です」（高速の案内・Uターン・目的地には付けない）。 */
export function turnPhrase(m: Maneuver, signal: number | null = null): string {
  if (m.kind === 'arrive') return '目的地です';
  if (m.kind === 'via') return m.name ? `経由地、${m.name}です` : '経由地です';
  if (m.hw === 'enter') {
    const from = m.name ? `${m.name}から` : '';
    const road = m.road ?? '高速道路';
    return `${SIDE[m.kind]}方向、${from}${road}に入ります${m.dest ? `。${m.dest}方面です` : ''}`;
  }
  if (m.hw === 'exit') {
    return `${m.name ? `${m.name}で` : ''}降ります。${SIDE[m.kind]}側の出口です${m.dest ? `。${m.dest}方面` : ''}`;
  }
  if (m.hw === 'jct') {
    return `${m.name ? `${m.name}、` : ''}${m.dest ? `${m.dest}方面、` : m.road ? `${m.road}へ、` : ''}${SIDE[m.kind]}方向です`;
  }
  if (m.kind === 'uturn') return 'Uターンです';
  const pre = signal ? signalWord(signal) : '';
  if (m.twostep === 'sure') return `${pre}${TURN_WORD[m.kind]}、二段階右折です`;
  if (m.twostep === 'maybe') return `${pre}${TURN_WORD[m.kind]}です。二段階右折の標識に注意してください`;
  return `${pre}${TURN_WORD[m.kind]}です`;
}

/** 寄る車線の一言（先の予告の後ろに付ける）。「。右の車線へ」「。進行方向別の車線があります。早めに右の車線へ」 */
export function lanePhrase(m: Maneuver): string {
  if (!m.lane || (m.kind !== 'right' && m.kind !== 'left')) return '';
  const side = TURN_WORD[m.kind];
  return m.lane === 'shinpou' ? `。進行方向別の車線があります。早めに${side}の車線へ` : `。${side}の車線へ`;
}

const MERGE_M = 30; // これより近い曲がる地点は 1 つにまとめる
const THEN_M = 80; // 直前の案内で「その先」と続けて言う近さ
const OFF_ROUTE_M = 35; // これより離れたら外れたと見る（GPS の誤差が大きいときは広げる）
const OFF_ROUTE_ROUGH_M = 80; // 線の形がまだ無い（交差点を直線で結んだ）経路のとき
const OFF_ROUTE_COUNT = 3; // 続けてこの回数離れたら外れた（1 秒ごとの位置で約 3 秒）
// 高速の上: 高架・トンネル・ビルの谷で位置が大きくずれても降りたと見ない。外れたと見るのは、降り口・JCT から
// MW_LEAVE_M 以内で、MW_OFF_M より離れた位置が MW_OFF_COUNT 回続いたときだけ（高速は途中で降りられない）
const MW_OFF_M = 120;
const MW_OFF_COUNT = 8;
const MW_LEAVE_M = 2500;
const HW_FAR2_M = 2000; // 高速の出口・JCT は 2 km・1 km・直前の 3 回知らせる
const HW_FAR_M = 1000;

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
  private readonly profile: MotorwayProfile | null;
  private tollSaid = new Set<number>();
  private viasPassed = 0;
  private readonly signals: number[]; // 道順に沿った信号の交差点の位置（m。signals.ts の signalsAlong）
  /** 最後に経路の上にいたとき、高速（自動車専用道路）の範囲だったか（探し直しで高速の上から出るため） */
  onMotorway = false;

  constructor(plan: Plan, items: Maneuver[], profile?: MotorwayProfile | null, signals?: number[] | null) {
    this.plan = plan;
    this.items = items;
    this.profile = profile ?? null;
    // 交差点を直線で結んだ経路（線の形がまだ無い）では、信号が線から外れて数がずれるので使わない
    this.signals = plan.detailed ? (signals ?? []) : [];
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
    this.onMotorway = old.onMotorway; // 探し直した直後も、高速の上なら高速の決まりで見る
    // 通り過ぎた経由地: 同じ経路を描き直したときは引き継ぐ。探し直した経路は残りの経由地だけを通るので、先頭が合わず 0 から
    const was = old.items.filter((m) => m.kind === 'via').slice(0, old.viasPassed);
    const now = this.items.filter((m) => m.kind === 'via');
    let k = 0;
    while (k < was.length && k < now.length && now[k].name === was[k].name && dist([now[k].lon, now[k].lat], [was[k].lon, was[k].lat]) < 30) k++;
    this.viasPassed = k;
    if (this.profile && old.profile) {
      // 同じ料金所（50 m 以内）はくり返さない
      for (const i of old.tollSaid) {
        const t = old.profile.tolls[i];
        const j = this.profile.tolls.findIndex((u) => Math.abs(u - t) < 50);
        if (j >= 0) this.tollSaid.add(j);
      }
    }
  }

  private inMotorway(along: number): boolean {
    return !!this.profile?.ranges.some(([a, b]) => along >= a - 20 && along <= b + 20);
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
    // 高速の上にいた直後は、大きくずれても近くの範囲で合わせる（経路の別の所へ飛ばない）
    if (best.lateral > (this.onMotorway ? 400 : this.offM)) scan(0, c.length);
    return best;
  }

  update(lon: number, lat: number, accuracy: number, speedKmh: number | null): { state: GuideState; speeches: Speech[] } {
    const s = this.snap(lon, lat);
    this.idx = s.idx;
    const mwNow = this.inMotorway(s.along);
    // 経路の高速の範囲にいるか、直前まで高速の上にいて経路に戻っていない間は高速の決まりで見る
    const useMw = mwNow || this.onMotorway;
    let limit = Math.max(this.offM, accuracy * 1.5);
    let need = OFF_ROUTE_COUNT;
    if (useMw) {
      limit = Math.max(MW_OFF_M, accuracy * 2);
      need = MW_OFF_COUNT;
      const canLeave = this.profile!.leaves.some((d) => d <= s.along + 50 && s.along - d <= MW_LEAVE_M);
      if (!canLeave) limit = Infinity; // 降り口から遠い所では、どれだけずれても降りたと見ない
    }
    this.offCount = s.lateral > limit ? this.offCount + 1 : 0;
    const offRoute = this.offCount >= need;
    if (!offRoute && s.lateral <= limit) this.onMotorway = mwNow;
    const remaining = Math.max(0, this.total - s.along);
    const next = this.items.find((m) => m.at > s.along + 5) ?? null;
    const toNext = next ? next.at - s.along : 0;
    const arrived = remaining < 20 || (next?.kind === 'arrive' && toNext < 20);
    const sigNo = next && !next.hw && next.kind !== 'arrive' && next.kind !== 'uturn' && next.kind !== 'via' ? signalNo(this.signals, s.along, next.at) : null;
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
      } else if ((next.hw === 'exit' || next.hw === 'jct') && toNext > near * 2) {
        // 高速の出口・JCT: 2 km・1 km の 2 回（近づいてから案内が始まったときは近い方だけ）
        if (toNext <= HW_FAR_M + 100 && !done.has('far')) {
          speeches.push({ text: `${distancePhrase(toNext)}、${turnPhrase(next)}`, urgent: false });
          done.add('far');
          done.add('far2');
        } else if (toNext <= HW_FAR2_M + 150 && toNext > HW_FAR_M + 300 && !done.has('far2')) {
          speeches.push({ text: `${distancePhrase(toNext)}、${turnPhrase(next)}`, urgent: false });
          done.add('far2');
        }
      } else if (toNext <= far && toNext > near * 2 && !done.has('far')) {
        speeches.push({ text: `${distancePhrase(toNext)}、${turnPhrase(next, sigNo)}${lanePhrase(next)}`, urgent: false });
        done.add('far');
      }
      this.said.set(i, done);
    }
    // 料金所（約 15 秒前・300 m より手前から）
    if (!offRoute && this.profile) {
      const v = Math.max(5, (speedKmh ?? 20) / 3.6);
      this.profile.tolls.forEach((t, i) => {
        const d = t - s.along;
        if (d > 20 && d <= Math.max(300, v * 15) && !this.tollSaid.has(i)) {
          this.tollSaid.add(i);
          speeches.push({ text: 'まもなく料金所です', urgent: false });
        }
      });
    }
    if (arrived && !this.arrivedSaid) {
      this.arrivedSaid = true;
      speeches.push({ text: '目的地に着きました。案内を終わります', urgent: true });
    }
    // 経由地を通り過ぎた（経路の上にいて、その地点の 5 m 手前を越えた）。数は減らさない
    if (!offRoute) {
      const vias = this.items.filter((m) => m.kind === 'via');
      const n = vias.filter((m) => m.at <= s.along + 5).length;
      for (let k = this.viasPassed; k < n; k++) {
        speeches.push({ text: vias[k].name ? `経由地、${vias[k].name}を通過しました` : '経由地を通過しました', urgent: false });
      }
      this.viasPassed = Math.max(this.viasPassed, n);
    }
    const remainingSec = this.total > 0 ? (this.plan.seconds * remaining) / this.total : 0;
    return {
      state: { along: s.along, lateral: s.lateral, offRoute, arrived, next, toNext, remaining, remainingSec, signalNo: sigNo, viasPassed: this.viasPassed },
      speeches,
    };
  }
}

/** lanes.json を節点の番号の表にする。道路網と番号が合わない（座標が 2 m 以上ずれる）ものは捨てる。 */
export function laneIndex(g: Graph, nodes: [number, number, number, [number, number][]][]): { index: LaneIndex; mismatched: number } {
  const index: LaneIndex = new Map();
  let mismatched = 0;
  for (const [n, lon, lat, by] of nodes) {
    if (n >= g.nodeLon.length || Math.abs(g.nodeLon[n] / 1e7 - lon) > 2e-5 || Math.abs(g.nodeLat[n] / 1e7 - lat) > 2e-5) {
      mismatched++;
      continue;
    }
    index.set(n, by);
  }
  return { index, mismatched };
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
