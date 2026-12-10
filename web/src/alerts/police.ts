// 愛知県警察の速度取締指針（重点路線）と可搬式オービスの実施予定（data/police/police.json。pipeline/build_police.py が作る）。
// 走行中に、今いる場所がどの対象エリアに入っているかを決め、入ったときの言葉を作る（試験: test/police.test.ts）。
//   対象エリア: 線（路線の道）から 25 m 以内、または市区町村の境界の中、または町の範囲の円の中。
//   可搬式は実施予定日（日本時間）だけ。速度取締指針はいつも（重点取締時間帯かどうかも返す）。
import { jst } from './engine.ts';

export interface PoliceItem {
  t: '指針' | '可搬';
  st: string; // 警察署
  route: string;
  where: string;
  kmh: string;
  time: [number, number][] | null; // 重点取締時間帯 [開始 hhmm, 終了 hhmm]
  school: boolean; // 登下校時間帯
  date?: string; // 可搬式の実施予定日 YYYY-MM-DD
  lines?: number[][]; // [経度e5, 緯度e5, ...]
  areas?: number[]; // areas の番号
  zone?: [number, number, number]; // [経度e5, 緯度e5, 半径 m]
}

export interface PoliceJson {
  version: string;
  source: string[];
  areas: { name: string; rings: number[][] }[];
  items: PoliceItem[];
}

export interface PoliceHit {
  i: number; // items の番号
  item: PoliceItem;
  inTime: boolean; // 重点取締時間帯の中（可搬式・登下校は false）
}

export const NEAR_LINE_M = 25;
const CELL = 0.004; // 線の小片を入れる升（度。約 400 m）
const KY = 110574;

/** 日本時間の日付 YYYY-MM-DD */
export function jstDate(now: Date): string {
  const j = jst(now);
  return `${j.y}-${String(j.m).padStart(2, '0')}-${String(j.d).padStart(2, '0')}`;
}

/** 時間帯の中か（23:00-2:00 のように日をまたぐものも） */
export function inWindows(w: [number, number][] | null, now: Date): boolean {
  if (!w) return false;
  const t = jst(now).hhmm;
  return w.some(([a, b]) => (a <= b ? a <= t && t < b : t >= a || t < b));
}

function inRing(x: number, y: number, r: number[]): boolean {
  let inside = false;
  const n = r.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = r[2 * i] / 1e5;
    const yi = r[2 * i + 1] / 1e5;
    const xj = r[2 * j] / 1e5;
    const yj = r[2 * j + 1] / 1e5;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-12) + xi) inside = !inside;
  }
  return inside;
}

/** 高速道路交通警察隊の行（高速道路の上だけが対象） */
export function isExpressway(item: PoliceItem): boolean {
  return item.st === '高速道路交通警察隊';
}

/** 今の道の様子。motorway は照合した区間が高速か（見分けられないときは null）、canMotorway は区分が高速を走れるか */
export interface PoliceRoad {
  motorway: boolean | null;
  canMotorway: boolean;
}

export class PoliceIndex {
  readonly data: PoliceJson;
  private readonly grid = new Map<string, number[]>(); // 升 → [項目, x0, y0, x1, y1, ...]（度）
  private readonly areaBox: [number, number, number, number][];

  constructor(d: PoliceJson) {
    this.data = d;
    d.items.forEach((it, i) => {
      for (const l of it.lines ?? []) {
        for (let k = 0; k + 3 < l.length; k += 2) {
          const x0 = l[k] / 1e5;
          const y0 = l[k + 1] / 1e5;
          const x1 = l[k + 2] / 1e5;
          const y1 = l[k + 3] / 1e5;
          const cx0 = Math.floor(Math.min(x0, x1) / CELL);
          const cx1 = Math.floor(Math.max(x0, x1) / CELL);
          const cy0 = Math.floor(Math.min(y0, y1) / CELL);
          const cy1 = Math.floor(Math.max(y0, y1) / CELL);
          for (let cx = cx0; cx <= cx1; cx++) {
            for (let cy = cy0; cy <= cy1; cy++) {
              const key = `${cx},${cy}`;
              let a = this.grid.get(key);
              if (!a) this.grid.set(key, (a = []));
              a.push(i, x0, y0, x1, y1);
            }
          }
        }
      }
    });
    this.areaBox = d.areas.map((a) => {
      let w = Infinity;
      let s = Infinity;
      let e = -Infinity;
      let n = -Infinity;
      for (const r of a.rings) {
        for (let k = 0; k < r.length; k += 2) {
          w = Math.min(w, r[k] / 1e5);
          e = Math.max(e, r[k] / 1e5);
          s = Math.min(s, r[k + 1] / 1e5);
          n = Math.max(n, r[k + 1] / 1e5);
        }
      }
      return [w, s, e, n];
    });
  }

  private inArea(ai: number, x: number, y: number): boolean {
    const [w, s, e, n] = this.areaBox[ai];
    if (x < w || x > e || y < s || y > n) return false;
    return this.data.areas[ai].rings.some((r) => inRing(x, y, r));
  }

  /** 今いる場所が入っている対象（可搬式は今日の分だけ） */
  hits(lon: number, lat: number, now: Date, road: PoliceRoad = { motorway: null, canMotorway: true }): PoliceHit[] {
    const today = jstDate(now);
    const kx = 111320 * Math.cos((lat * Math.PI) / 180);
    const near = new Set<number>();
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const a = this.grid.get(`${gx},${gy}`);
        if (!a) continue;
        for (let k = 0; k < a.length; k += 5) {
          const i = a[k];
          if (near.has(i)) continue;
          const ax = (a[k + 1] - lon) * kx;
          const ay = (a[k + 2] - lat) * KY;
          const bx = (a[k + 3] - lon) * kx;
          const by = (a[k + 4] - lat) * KY;
          const dx = bx - ax;
          const dy = by - ay;
          const L2 = dx * dx + dy * dy || 1e-9;
          const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
          if (Math.hypot(ax + t * dx, ay + t * dy) <= NEAR_LINE_M) near.add(i);
        }
      }
    }
    const out: PoliceHit[] = [];
    this.data.items.forEach((item, i) => {
      if (item.t === '可搬' && item.date !== today) return;
      // 高速の行は高速の上だけ、一般道の行（可搬式も）は高速の上では出さない（高架の上下の道を取り違えない）
      const ex = isExpressway(item);
      if (ex && !road.canMotorway) return;
      if (road.motorway !== null && ex !== road.motorway) return;
      let inside = false;
      if (item.lines) inside = near.has(i);
      else if (item.areas) inside = item.areas.some((ai) => this.inArea(ai, lon, lat));
      else if (item.zone) {
        const [zx, zy, r] = item.zone;
        inside = Math.hypot((zx / 1e5 - lon) * kx, (zy / 1e5 - lat) * KY) <= r;
      }
      if (inside) out.push({ i, item, inTime: !item.school && inWindows(item.time, now) });
    });
    return out;
  }
}

const hhmm = (v: number) => `${Math.floor(v / 100)}時${v % 100 ? `${v % 100}分` : ''}`;

/** 対象に入ったときの言葉 */
export function policePhrase(h: PoliceHit): string {
  const it = h.item;
  if (it.t === '可搬') {
    return `今日は、${it.where}${it.route ? `の${it.route}` : ''}で、可搬式オービスの実施予定があります`;
  }
  const kind = it.lines ? '速度取締りの重点路線です' : '速度取締りの重点エリアです';
  const lim = /^\d+$/.test(it.kmh) ? `。制限速度は${it.kmh}キロ` : '';
  const when = it.school
    ? '。登下校の時間帯は特に注意してください'
    : h.inTime
      ? '。今は重点取締りの時間帯です'
      : it.time && it.time.length
        ? `。重点の時間は、${it.time.map(([a, b]) => `${hhmm(a)}から${hhmm(b)}`).join('と')}です`
        : '';
  return kind + lim + when;
}

/** 画面のマークの短い文 */
export function policeBadge(h: PoliceHit): string {
  const it = h.item;
  if (it.t === '可搬') return `可搬式オービス予定 ${it.where}${it.route ? ` ${it.route}` : ''}`;
  const lim = /^\d+$/.test(it.kmh) ? `${it.kmh}km/h` : it.kmh;
  const t = it.school ? '登下校時' : (it.time ?? []).map(([a, b]) => `${Math.floor(a / 100)}:${String(a % 100).padStart(2, '0')}-${Math.floor(b / 100)}:${String(b % 100).padStart(2, '0')}`).join(' ');
  return `取締り重点 ${lim}${t ? ` ${t}` : ''}`;
}

const REANNOUNCE_MS = 120000; // 出て 2 分たてば、次に入ったときにまた話す

/** 入ったときだけ話す（同じ回に入ったものは 2 つまで） */
export class PoliceAnnouncer {
  private readonly seen = new Map<number, number>(); // 項目 → 最後に中にいた時刻
  update(hits: PoliceHit[], now: number): string[] {
    const out: string[] = [];
    // 可搬式を先に（その日だけの知らせ）
    const sorted = [...hits].sort((a, b) => (a.item.t === b.item.t ? 0 : a.item.t === '可搬' ? -1 : 1));
    for (const h of sorted) {
      const last = this.seen.get(h.i);
      if (last === undefined || now - last > REANNOUNCE_MS) {
        if (out.length >= 2) continue; // 話しきれない分は次の回に（中にいた印も付けない）
        out.push(policePhrase(h));
      }
      this.seen.set(h.i, now);
    }
    return out;
  }
}
