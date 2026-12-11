// 高速の分岐の案内板（青の案内の上に出す緑の板）の中身を、道路網と高速の表（motorway.json）から作る（2026-12-11）。
//   - 経路が通る高速・有料道路の分かれ道ごとに、分かれる道（左から順）の矢印・路線番号・道の名前・方面を出す。
//     経路が本線をそのまま進み、ほかが一般道へ降りる出口だけの所は出さない（出口ごとに板が出ると多すぎる）
//   - 方面は OSM の destination（ランプに約 6 割）。無い分かれ道は、その先にある IC・JCT の名前から作る（auto）
//   - 車線の矢印: 分かれ道の手前の区間に OSM の turn:lanes があればそれ。無ければ、手前の車線数が分かれた先の車線数の
//     合計と同じとき（車線がそのまま分かれる）だけ、左の車線から左の道へ順に割り当てる（推定。lanesFrom = 'count'）
import { bearing, cumulative, dist, turnAngle } from './guide.ts';
import { isLinkClass, roadClass, type Graph } from './graph.ts';
import { isHighwayEdge, type MotorwayIndex } from './motorway.ts';
import type { Plan } from './service.ts';

export type BoardSide = 'left' | 'straight' | 'right';

export interface BoardBranch {
  angle: number; // 入ってきた向きから測った分かれる角度（度。右が正）
  side: BoardSide;
  refs: string[]; // 路線番号（E1A・C3 など）
  road?: string; // 道の名前（東名高速道路）
  dests: string[]; // 方面（名古屋・豊田）
  auto: boolean; // 方面を IC・JCT の名前から作った
  exit: boolean; // 一般道へ降りる
  onRoute: boolean;
}

export interface BoardLane {
  turns: BoardSide[];
  route: boolean; // 経路の道へ行ける車線
}

export interface Board {
  at: number; // 分かれ道の地点（経路の始めからの m）
  from: number; // 板を出し始める地点（2 km 手前。ただしこの分かれ道へ続く高速の区間に入った所より前にはしない）
  node: number;
  title: string; // 宮野木JCT・笠寺出口（名前が無ければ空）
  num?: string; // 出口番号
  branches: BoardBranch[]; // 左から順
  lanes: BoardLane[] | null;
  lanesFrom: 'osm' | 'count' | null;
}

export const BOARD_AHEAD_M = 2000; // 分かれ道のこれだけ手前から板を出す
const FOLLOW_M = 30000; // 分かれた先をこの長さまでたどって、道の名前・方面・IC の名前を探す
const STRAIGHT_DEG = 20;

/** 辺の線（進む向きの順）。形が読めていなければ節点 2 つ */
function edgePts(g: Graph, e: number, from: number): [number, number][] {
  const to = g.edgeTo[e];
  const a: [number, number] = [g.nodeLon[from] / 1e7, g.nodeLat[from] / 1e7];
  const b: [number, number] = [g.nodeLon[to] / 1e7, g.nodeLat[to] / 1e7];
  if (!g.segFirst.length) return [a, b];
  const s = g.edgeSeg[e];
  const pts: [number, number][] = [];
  for (let i = g.segFirst[s]; i <= g.segLast[s]; i++) pts.push([g.shapeLon[i] / 1e7, g.shapeLat[i] / 1e7]);
  if (pts.length < 2) return [a, b];
  // 区間の形は区間の向きの順。辺の始めの節点に近い方を先にする
  if (dist(pts[0], a) > dist(pts[pts.length - 1], a)) pts.reverse();
  return pts;
}

/** 線の始めから m メートル（届かなければ終わり）までの向き */
function startBearing(pts: [number, number][], m = 60): number {
  let d = 0;
  for (let i = 1; i < pts.length; i++) {
    d += dist(pts[i - 1], pts[i]);
    if (d >= m) return bearing(pts[0], pts[i]);
  }
  return bearing(pts[0], pts[pts.length - 1]);
}

/** OSM の ref から案内板の路線番号（E1A・C3）だけ。国道の番号（475）は出さない */
export function boardRefs(s: string | undefined): string[] {
  if (!s) return [];
  return [...new Set(s.split(/[;・]/).map((x) => x.trim()).filter((x) => /^[EC]\d+[A-Z]?$/.test(x)))];
}

/** IC・JCT の名前から方面の字（「豊田JCT」→「豊田」・「刈谷PA/スマートIC(上り)」→「刈谷」） */
export function placeWord(name: string): string {
  return name
    .split('/')[0]
    .replace(/\s*[（(][^（(]*[)）]$/, '')
    .replace(/(スマートIC|スマートインターチェンジ|IC|ＩＣ|JCT|ＪＣＴ|ジャンクション|インターチェンジ|インター|出口|入口|ランプ|料金所|PA|SA)$/, '')
    .trim();
}

/** SA・PA（「/」の前が SA・PA）。その先の方面には使わない（案内板の方面は IC・JCT・地名） */
export function isRestArea(name: string): boolean {
  return /(SA|PA)$/.test(name.split('/')[0].replace(/\s*[（(][^（(]*[)）]$/, '').trim());
}

/** turn:lanes の 1 車線分の向き */
function laneTurns(s: string): BoardSide[] {
  const out = new Set<BoardSide>();
  for (const t of s.split(';').map((x) => x.trim())) {
    if (/left/.test(t) && !/merge_to/.test(t)) out.add('left');
    else if (/right/.test(t) && !/merge_to/.test(t)) out.add('right');
    else out.add('straight'); // through・none・空・merge_to_*
  }
  return [...out];
}

interface Info {
  refs: string[];
  road?: string;
  dest?: string;
  destRef?: string;
  places: string[];
  exit: boolean;
  firstLanes: number;
}

/**
 * 分かれた先をたどる。path があればその辺の並び（経路）、無ければ毎回いちばん曲がらない高速の辺（本線の上なら本線を先に）。
 */
function follow(g: Graph, mw: MotorwayIndex, v: number, e0: number, mask: number, path?: number[]): Info {
  const info: Info = { refs: [], places: [], exit: false, firstLanes: mw.segLanes.get(g.edgeSeg[e0]) ?? 0 };
  let from = v;
  let e = e0;
  let d = 0;
  let mainSeen = false;
  for (let step = 0; step < 800; step++) {
    const f = g.edgeFlags[e];
    if (!isHighwayEdge(f)) break; // 一般道に出た（本線に入らずに出たなら下の exit）
    const s = g.edgeSeg[e];
    const main = !isLinkClass(roadClass(f));
    // 方面・行き先の路線番号は、本線に入る前（ランプの上）のものを使う。本線に入ってからは本線の名前と番号
    if (!mainSeen) {
      info.dest ??= mw.segDest.get(s) || undefined;
      info.destRef ??= mw.segDestRef.get(s) || undefined;
    }
    if (main) {
      info.road ??= mw.segName.get(s)?.split(';')[0].trim() || undefined; // 「セントレアライン;知多横断道路」は前の名前
      if (!info.refs.length) info.refs = boardRefs(mw.segRef.get(s));
      mainSeen = true;
    }
    d += g.edgeLenDm[e] / 10;
    const to = g.edgeTo[e];
    const j = mw.junction.get(to);
    if (j?.name && !isRestArea(j.name)) {
      const w = placeWord(j.name);
      if (w && !info.places.includes(w)) info.places.push(w);
    }
    if (d > FOLLOW_M || info.places.length >= 3) break;
    // 次の辺
    let next = -1;
    if (path) {
      if (step + 1 >= path.length) break;
      next = path[step + 1];
    } else {
      const inB = startBearing(edgePts(g, e, from).reverse()) + 180;
      let best = Infinity;
      for (let x = g.csrOffset[to]; x < g.csrOffset[to + 1]; x++) {
        if (g.edgeTo[x] === from || !(g.edgeFlags[x] & mask)) continue;
        const fx = g.edgeFlags[x];
        const a = Math.abs(turnAngle(inB, startBearing(edgePts(g, x, to))));
        // 高速の辺を先に、本線の上なら本線を先に（出口へ曲がらない）
        const cost = a + (isHighwayEdge(fx) ? 0 : 1000) + (main && isLinkClass(roadClass(fx)) ? 200 : 0);
        if (cost < best) {
          best = cost;
          next = x;
        }
      }
      if (next < 0) break;
    }
    from = to;
    e = next;
  }
  if (!mainSeen) info.exit = true;
  return info;
}

function sideOf(angle: number): BoardSide {
  return angle < -STRAIGHT_DEG ? 'left' : angle > STRAIGHT_DEG ? 'right' : 'straight';
}

/** 経路が通る高速・有料道路の分かれ道の案内板（経路の順）。mask は区分の印 */
export function highwayBoards(g: Graph, plan: Plan, mw: MotorwayIndex, mask: number): Board[] {
  const { nodes, edges } = plan.result;
  const cum = cumulative(plan.coords);
  const out: Board[] = [];
  for (let k = 1; k < edges.length; k++) {
    const ein = edges[k - 1];
    if (!isHighwayEdge(g.edgeFlags[ein])) continue;
    const v = nodes[k];
    const outs: number[] = [];
    for (let e = g.csrOffset[v]; e < g.csrOffset[v + 1]; e++) {
      if (g.edgeTo[e] === nodes[k - 1] || !(g.edgeFlags[e] & mask) || !isHighwayEdge(g.edgeFlags[e])) continue;
      outs.push(e);
    }
    const routeE = edges[k];
    if (outs.length < 2 || !outs.includes(routeE)) continue;
    const inPts = edgePts(g, ein, nodes[k - 1]).reverse(); // 分かれ道から手前へ
    const inB = (startBearing(inPts) + 180) % 360;
    const branches = outs.map((e) => {
      const info = follow(g, mw, v, e, mask, e === routeE ? edges.slice(k) : undefined);
      const angle = turnAngle(inB, startBearing(edgePts(g, e, v)));
      return { e, info, angle };
    });
    branches.sort((a, b) => a.angle - b.angle);
    const rb = branches.find((b) => b.e === routeE)!;
    const inMain = !isLinkClass(roadClass(g.edgeFlags[ein]));
    const routeMain = !isLinkClass(roadClass(g.edgeFlags[routeE]));
    // 本線をそのまま進み、ほかは一般道へ降りる出口だけ → 出さない
    if (inMain && routeMain && branches.every((b) => b === rb || b.info.exit)) continue;
    // 左・まっすぐ・右（2 本とも小さい角度の Y 字は、左の方を左・右の方を右）
    const sides = branches.map((b) => sideOf(b.angle));
    if (branches.length === 2 && sides[0] === sides[1]) {
      sides[0] = 'left';
      sides[1] = 'right';
    }
    const j = mw.junction.get(v);
    const bb: BoardBranch[] = branches.map((b, i) => {
      // 数字だけの方面（「155」。国道か県道か分からない番号）は出さない
      const dests = (b.info.dest ?? '').split('・').map((x) => x.trim()).filter((x) => x && !/^\d+$/.test(x));
      let auto = false;
      if (!dests.length) {
        // 方面が無い: その先の IC・JCT の名前（この分かれ道の名前は除く）。降りるだけの出口は出口の名前
        const here = j?.name ? placeWord(j.name) : '';
        const ps = b.info.places.filter((p) => p !== here).slice(0, 2);
        if (ps.length) {
          dests.push(...ps);
          auto = true;
        } else if (b.info.exit && here) {
          dests.push(here);
          auto = true;
        }
      }
      const refs = boardRefs(b.info.destRef).length ? boardRefs(b.info.destRef) : b.info.refs;
      return { angle: Math.round(b.angle), side: sides[i], refs, road: b.info.road, dests: dests.slice(0, 3), auto, exit: b.info.exit, onRoute: b.e === routeE };
    });
    // どの道にも方面・路線番号・道の名前が無い板は出さない（矢印だけでは案内にならない）
    if (bb.every((b) => !b.dests.length && !b.refs.length && (b.exit || !b.road))) continue;
    // 車線
    let lanes: BoardLane[] | null = null;
    let lanesFrom: Board['lanesFrom'] = null;
    const rSide = bb.find((b) => b.onRoute)!.side;
    const tl = mw.segTurnLanes.get(g.edgeSeg[ein]);
    if (tl) {
      const ls = tl.split('|').map((x) => laneTurns(x));
      const route = ls.map((t) => t.includes(rSide));
      if (route.some(Boolean)) {
        lanes = ls.map((t, i) => ({ turns: t, route: route[i] }));
        lanesFrom = 'osm';
      }
    }
    if (!lanes) {
      const nIn = mw.segLanes.get(g.edgeSeg[ein]) ?? 0;
      const nb = branches.map((b) => b.info.firstLanes);
      if (nIn > 0 && nb.every((n) => n > 0) && nb.reduce((a, b) => a + b, 0) === nIn) {
        lanes = [];
        branches.forEach((b, i) => {
          for (let x = 0; x < nb[i]; x++) lanes!.push({ turns: [bb[i].side], route: bb[i].onRoute });
        });
        lanesFrom = 'count';
      }
    }
    // この分かれ道へ続く高速の区間の始め（経路の辺を手前へたどる）
    let hwStart = k - 1; // 高速の辺が続く始めの辺の番号（その始めの節点から高速）
    while (hwStart > 0 && isHighwayEdge(g.edgeFlags[edges[hwStart - 1]])) hwStart--;
    const at = cum[plan.nodeAt[k]];
    out.push({
      at,
      from: Math.max(at - BOARD_AHEAD_M, cum[plan.nodeAt[hwStart]]),
      node: v,
      title: j?.name ?? '',
      num: j?.ref || undefined,
      branches: bb,
      lanes,
      lanesFrom,
    });
  }
  return out;
}

/** 板の距離の字（1 km 以上は 0.1 km、未満は 50 m 単位） */
export function boardDistance(m: number): string {
  if (m >= 1000) return `${(Math.round(m / 100) / 10).toFixed(1).replace(/\.0$/, '')}km`;
  return `${Math.max(50, Math.round(m / 50) * 50)}m`;
}
