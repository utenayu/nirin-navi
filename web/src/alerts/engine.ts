// 交通規制の警告の判定（画面の部品から切り離した純粋な関数。試験: test/engine.test.ts）。
// データは pipeline/jartic.py の書き出し（升ごとの JSON）。区分の印は 1=原付一種 2=原付二種 4=126cc 以上。
import { isHoliday } from './holidays.ts';

export type Window = [number, number, number]; // 開始 hhmm, 終了 hhmm, 曜日コード（0=毎日）
export type ExWindow = [number, number, number, number]; // ＋ 除外する区分の印

export interface Rule {
  m: number; // 対象の区分の印
  w: Window[] | null; // null はいつも
  x?: ExWindow[];
  q?: string[];
}

export interface Cell {
  stop: [number, number, number][]; // 経度, 緯度, 止まる向き（進む向きの方位）
  // 制限速度, 条件, 線（経度・緯度の並び）, 高速の線なら 1・一般道なら 0（2026-12-11 から。古いデータには無い）
  spd: [number, number, number[], number?][];
  ow: [number, number[]][]; // 条件, 線（禁止の向きの順）
  cl: [number, string, number[]][]; // 条件, 名前, 線
  ts: [number, number, number[], number[]][]; // 経度, 緯度, 二段階右折になる入り方の向き（確か）, 同（かもしれない）
}

export interface Position {
  lon: number;
  lat: number;
  heading: number | null;
  speedKmh: number | null;
}

export type AlertKind = 'wrongway' | 'closed' | 'noentry' | 'closedAhead' | 'stop' | 'twostep' | 'twostepMaybe' | 'camera';

export interface Alert {
  id: string;
  kind: AlertKind;
  dist: number; // m（その場なら 0）
}

export interface Evaluation {
  limitKmh: number | null; // その区分に当てはまる制限速度
  signKmh: number | null; // 標識の値（原付一種は 30 を超える標識でも 30 まで）
  alerts: Alert[];
}

export const MOPED = 1;
export const MOPED_CAP = 30;

const PRIORITY: Record<AlertKind, number> = {
  wrongway: 0,
  closed: 1,
  noentry: 2,
  closedAhead: 3,
  stop: 4,
  twostep: 5,
  twostepMaybe: 6,
  camera: 7,
};

// ---- 時間の条件 --------------------------------------------------------------

interface Jst {
  y: number;
  m: number;
  d: number;
  dow: number; // 0=日
  hhmm: number;
}

export function jst(now: Date): Jst {
  const t = new Date(now.getTime() + 9 * 3600 * 1000);
  return {
    y: t.getUTCFullYear(),
    m: t.getUTCMonth() + 1,
    d: t.getUTCDate(),
    dow: t.getUTCDay(),
    hhmm: t.getUTCHours() * 100 + t.getUTCMinutes(),
  };
}

function prevDay(j: Jst): Jst {
  const t = new Date(Date.UTC(j.y, j.m - 1, j.d - 1));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), dow: t.getUTCDay(), hhmm: 2400 };
}

// 曜日コード（JARTIC 共通コード 9）。分からないコード（99 その他など）は「当てはまる」側に倒す。
export function dayMatches(code: number, j: Jst): boolean {
  const sat = j.dow === 6;
  const sun = j.dow === 0;
  const hol = isHoliday(j.y, j.m, j.d);
  switch (code) {
    case 0:
      return true;
    case 1:
      return sat || sun;
    case 2:
      return sat || sun || hol;
    case 3:
      return sun || hol;
    case 4:
      return sat;
    case 5:
      return sun;
    case 6:
      return hol;
    default:
      return true;
  }
}

// 時間の窓に入っているか。日付をまたぐ窓（2100-600）は、曜日コードを開始の日で見る（説明書のとおり）。
export function inWindow(w: [number, number, number, ...number[]], now: Date): boolean {
  const [s, e, wd] = w;
  const j = jst(now);
  if (s === e) return dayMatches(wd, j);
  if (s < e) return j.hhmm >= s && j.hhmm < e && dayMatches(wd, j);
  return (j.hhmm >= s && dayMatches(wd, j)) || (j.hhmm < e && dayMatches(wd, prevDay(j)));
}

export function ruleApplies(rule: Rule | undefined, cls: number, now: Date): boolean {
  if (!rule || !(rule.m & cls)) return false;
  if (rule.x) for (const x of rule.x) if (x[3] & cls && inWindow(x, now)) return false;
  if (!rule.w) return true;
  return rule.w.some((w) => inWindow(w, now));
}

// ---- 形 ---------------------------------------------------------------------

interface Local {
  kx: number;
  ky: number;
  lon0: number;
  lat0: number;
}

function local(lon: number, lat: number): Local {
  return { kx: 111320 * Math.cos((lat * Math.PI) / 180), ky: 110574, lon0: lon, lat0: lat };
}

function toXY(L: Local, lon: number, lat: number): [number, number] {
  return [(lon - L.lon0) * L.kx, (lat - L.lat0) * L.ky];
}

interface Near {
  dist: number;
  ux: number; // いちばん近い小片の向き（線の並びの向き、単位ベクトル）
  uy: number;
}

// 線（経度・緯度の並び）への最短距離と、その小片の向き。firstFar m より先から始まる線は調べない。
function nearLine(L: Local, flat: number[], firstFar = 2000): Near | null {
  const [fx, fy] = toXY(L, flat[0], flat[1]);
  if (Math.abs(fx) > firstFar || Math.abs(fy) > firstFar) return null;
  let best: Near | null = null;
  let [ax, ay] = [fx, fy];
  for (let i = 2; i < flat.length; i += 2) {
    const [bx, by] = toXY(L, flat[i], flat[i + 1]);
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 > 0) {
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2));
      const px = ax + t * dx;
      const py = ay + t * dy;
      const d = Math.hypot(px, py);
      if (!best || d < best.dist) {
        const l = Math.sqrt(l2);
        best = { dist: d, ux: dx / l, uy: dy / l };
      }
    }
    ax = bx;
    ay = by;
  }
  return best;
}

function unit(headingDeg: number): [number, number] {
  const r = (headingDeg * Math.PI) / 180;
  return [Math.sin(r), Math.cos(r)];
}

function angleDiff(a: number, b: number): number {
  const d = Math.abs(((a - b) % 360) + 360) % 360;
  return d > 180 ? 360 - d : d;
}

// 前方の点: 進む向きに沿った距離と横のずれ。
function ahead(L: Local, hx: number, hy: number, lon: number, lat: number): { along: number; lateral: number } {
  const [x, y] = toXY(L, lon, lat);
  return { along: x * hx + y * hy, lateral: Math.abs(x * hy - y * hx) };
}

// ---- 判定 -------------------------------------------------------------------

export const LIMITS = {
  onRoad: 12, // 区間の上にいるとみる距離（m）
  angle: 35, // 向きがそろっているとみる角度（度）
  stopAhead: 80,
  stopLateral: 15,
  noEntryAhead: 40,
  closedAhead: 60,
  twoStepAhead: 150,
  twoStepLateral: 20,
  cameraAhead: 300, // 速度取締機（OSM の highway=speed_camera）を知らせる前方の距離
  cameraLateral: 25,
};

/**
 * 前方の速度取締機の警告。cams は [経度e5, 緯度e5]（pois.json の cameras）。動いているときだけ、進む向きの
 * 前方 cameraAhead m 以内・横に cameraLateral m 以内のものを近い順に返す（OSM の向きの印は道の線の向きに対するもので、
 * 点だけでは読めないので使わない）。
 */
export function cameraAlerts(cams: [number, number][], pos: Position): Alert[] {
  if (pos.heading === null || !cams.length) return [];
  const L = local(pos.lon, pos.lat);
  const [hx, hy] = unit(pos.heading);
  const out: Alert[] = [];
  const near = LIMITS.cameraAhead / 111000 + 0.001;
  for (const [xe5, ye5] of cams) {
    const lon = xe5 / 1e5;
    const lat = ye5 / 1e5;
    if (Math.abs(lat - pos.lat) > near || Math.abs(lon - pos.lon) > near * 1.3) continue;
    const a = ahead(L, hx, hy, lon, lat);
    if (a.along < 0 || a.along > LIMITS.cameraAhead || a.lateral > LIMITS.cameraLateral) continue;
    out.push({ id: `cam:${xe5},${ye5}`, kind: 'camera', dist: a.along });
  }
  return out.sort((a, b) => a.dist - b.dist);
}

/**
 * 今の位置の警告を決める。road は道路網で見分けた逆走・進入禁止（roadmatch.ts）。渡されたときは、
 * 一方通行の線との距離で決める判定（中央分離帯の反対車線を拾うことがある）の代わりに使う。
 */
/**
 * onMotorway は道路網の照合で見分けた今の道が高速か（分からなければ null）。分かるときは、制限速度はその種類の線だけを使い、
 * 高速の上では一般道の一時停止・一方通行・通行止め・二段階右折を出さない（高架の下の道の規制を拾わない。2026-12-11）。
 */
export function evaluate(
  cells: Cell[],
  rules: Rule[],
  pos: Position,
  cls: number,
  now: Date,
  road?: Alert[] | null,
  onMotorway: boolean | null = null,
): Evaluation {
  const L = local(pos.lon, pos.lat);
  const cosLim = Math.cos((LIMITS.angle * Math.PI) / 180);
  const moving = pos.heading !== null;
  const [hx, hy] = moving ? unit(pos.heading!) : [0, 0];
  const alerts: Alert[] = [];
  let sign: number | null = null;
  let signDist = Infinity;

  for (const c of cells) {
    // 制限速度: 進む向きとそろった、いちばん近い区間（止まっているときは 8 m 以内）
    for (const [v, rid, flat, mw] of c.spd) {
      if (onMotorway !== null && mw !== undefined && (mw === 1) !== onMotorway) continue;
      const n = nearLine(L, flat);
      if (!n) continue;
      const lim = moving ? LIMITS.onRoad : 8;
      if (n.dist > lim) continue;
      if (moving && Math.abs(n.ux * hx + n.uy * hy) < cosLim) continue;
      if (!ruleApplies(rules[rid], cls, now)) continue;
      if (n.dist < signDist - 0.5 || (Math.abs(n.dist - signDist) <= 0.5 && sign !== null && v < sign)) {
        sign = v;
        signDist = n.dist;
      }
    }
    if (!moving || onMotorway === true) continue;
    // 一時停止: 前方で、止まる向きが進む向きとそろったもの
    for (const [lon, lat, brg] of c.stop) {
      const a = ahead(L, hx, hy, lon, lat);
      if (a.along < 0 || a.along > LIMITS.stopAhead || a.lateral > LIMITS.stopLateral) continue;
      if (angleDiff(brg, pos.heading!) > LIMITS.angle) continue;
      alerts.push({ id: `stop:${lon},${lat}`, kind: 'stop', dist: a.along });
    }
    // 一方通行: 禁止の向きに走っている／その入口が前方にある（道路網で見分けたときは下で足す）
    for (const [rid, flat] of road ? [] : c.ow) {
      const n = nearLine(L, flat);
      if (!n) continue;
      if (n.dist > LIMITS.noEntryAhead + 20) continue;
      if (!ruleApplies(rules[rid], cls, now)) continue;
      if (n.dist <= LIMITS.onRoad && n.ux * hx + n.uy * hy >= cosLim) {
        alerts.push({ id: `ow:${flat[0]},${flat[1]}`, kind: 'wrongway', dist: 0 });
        continue;
      }
      const a = ahead(L, hx, hy, flat[0], flat[1]);
      if (a.along >= 0 && a.along <= LIMITS.noEntryAhead && a.lateral <= LIMITS.onRoad) {
        const [x0, y0] = toXY(L, flat[0], flat[1]);
        const [x1, y1] = toXY(L, flat[2], flat[3]);
        const l = Math.hypot(x1 - x0, y1 - y0) || 1;
        if (((x1 - x0) / l) * hx + ((y1 - y0) / l) * hy >= cosLim) {
          alerts.push({ id: `ow:${flat[0]},${flat[1]}`, kind: 'noentry', dist: a.along });
        }
      }
    }
    // 通行止め
    for (const [rid, , flat] of c.cl) {
      const n = nearLine(L, flat);
      if (!n || n.dist > LIMITS.closedAhead + 20) continue;
      if (!ruleApplies(rules[rid], cls, now)) continue;
      if (n.dist <= LIMITS.onRoad && Math.abs(n.ux * hx + n.uy * hy) >= cosLim) {
        alerts.push({ id: `cl:${flat[0]},${flat[1]}`, kind: 'closed', dist: 0 });
        continue;
      }
      const ends = [
        [flat[0], flat[1], flat[2], flat[3]],
        [flat[flat.length - 2], flat[flat.length - 1], flat[flat.length - 4], flat[flat.length - 3]],
      ];
      for (const [lon, lat, lon2, lat2] of ends) {
        const a = ahead(L, hx, hy, lon, lat);
        if (a.along < 0 || a.along > LIMITS.closedAhead || a.lateral > LIMITS.onRoad) continue;
        const [x0, y0] = toXY(L, lon, lat);
        const [x1, y1] = toXY(L, lon2, lat2);
        const l = Math.hypot(x1 - x0, y1 - y0) || 1;
        if (((x1 - x0) / l) * hx + ((y1 - y0) / l) * hy >= cosLim) {
          alerts.push({ id: `cl:${flat[0]},${flat[1]}`, kind: 'closedAhead', dist: a.along });
          break;
        }
      }
    }
    // 二段階右折（原付一種だけ）
    if (cls & MOPED) {
      for (const [lon, lat, sure, maybe] of c.ts) {
        const a = ahead(L, hx, hy, lon, lat);
        if (a.along < 0 || a.along > LIMITS.twoStepAhead || a.lateral > LIMITS.twoStepLateral) continue;
        const match = (brgs: number[]) => brgs.some((b) => angleDiff(b, pos.heading!) <= LIMITS.angle);
        if (match(sure)) alerts.push({ id: `ts:${lon},${lat}`, kind: 'twostep', dist: a.along });
        else if (match(maybe)) alerts.push({ id: `ts:${lon},${lat}`, kind: 'twostepMaybe', dist: a.along });
      }
    }
  }
  if (road && moving) alerts.push(...road);
  alerts.sort((a, b) => PRIORITY[a.kind] - PRIORITY[b.kind] || a.dist - b.dist);
  // 同じものは 1 つに
  const seen = new Set<string>();
  const uniq = alerts.filter((a) => (seen.has(a.id) ? false : (seen.add(a.id), true)));
  const limit = sign === null ? null : cls & MOPED ? Math.min(sign, MOPED_CAP) : sign;
  return { limitKmh: limit, signKmh: sign, alerts: uniq };
}
