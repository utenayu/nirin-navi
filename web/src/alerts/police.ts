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
  dist?: number; // 線の項目: 線までの距離（m）
}

export const NEAR_LINE_M = 25;
/** 線の項目は、進む向きとこの角度（度）以内に沿う線だけを拾う（交差点で横切る路線を拾わない） */
export const ALONG_DEG = 35;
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
  /** 進む向き（度、北から時計回り）。null なら向きで絞らない（止まっているときなど） */
  heading?: number | null;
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
    const near = new Map<number, number>(); // 項目 → 線までの距離（m）
    const hd = road.heading ?? null;
    const cx = Math.floor(lon / CELL);
    const cy = Math.floor(lat / CELL);
    for (let gx = cx - 1; gx <= cx + 1; gx++) {
      for (let gy = cy - 1; gy <= cy + 1; gy++) {
        const a = this.grid.get(`${gx},${gy}`);
        if (!a) continue;
        for (let k = 0; k < a.length; k += 5) {
          const i = a[k];
          const ax = (a[k + 1] - lon) * kx;
          const ay = (a[k + 2] - lat) * KY;
          const bx = (a[k + 3] - lon) * kx;
          const by = (a[k + 4] - lat) * KY;
          const dx = bx - ax;
          const dy = by - ay;
          const L2 = dx * dx + dy * dy || 1e-9;
          const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
          const d = Math.hypot(ax + t * dx, ay + t * dy);
          if (d > NEAR_LINE_M || d >= (near.get(i) ?? Infinity)) continue;
          if (hd !== null) {
            // 線の小片の向きと進む向きの差（上り・下りどちらでもよいので 0〜90 度に）
            const b = (Math.atan2(dx, dy) * 180) / Math.PI;
            const diff = Math.abs((((b - hd) % 180) + 180) % 180);
            if (Math.min(diff, 180 - diff) > ALONG_DEG) continue;
          }
          near.set(i, d);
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
      if (!inside) return;
      const hit: PoliceHit = { i, item, inTime: !item.school && inWindows(item.time, now) };
      if (item.lines) hit.dist = near.get(i);
      out.push(hit);
    });
    return out;
  }
}

const hhmm = (v: number) => `${Math.floor(v / 100)}時${v % 100 ? `${v % 100}分` : ''}`;

/** 項目の制限速度の数（「30・40」なら [30, 40]） */
export function itemKmhs(it: PoliceItem): number[] {
  return (it.kmh.match(/\d+/g) ?? []).map(Number);
}

/**
 * 今いる場所の当たりから、画面と音声で知らせる 1 件を選ぶ（何枚も出ると地図が見づらい。2026-12-11 ユーザー指示）。
 * 今走っている道に合うものを先にする:
 *   1. 線の項目（進む向きに沿う路線。hits で絞ってある）
 *   2. 今日の可搬式（市区町村・町の範囲）
 *   3. 指針のエリア・円（路線の線が無い項目）。今の道の制限速度が分かるときは、項目の速度と同じものだけ
 *      （栄のあたりでは大津町線 50・矢場町線 60・久屋線 40 の円が重なり、走っている道と違う速度が出ていた）
 * 同じ順位では、重点の時間帯の中・線に近い・番号の小さい順。
 */
export function pickPolice(hits: PoliceHit[], limitKmh: number | null): PoliceHit | null {
  const rank = (h: PoliceHit): number => {
    if (h.item.lines) return 0;
    if (h.item.t === '可搬') return 1;
    const ks = itemKmhs(h.item);
    if (limitKmh !== null && ks.length && !ks.includes(limitKmh)) return -1;
    return 2;
  };
  let best: PoliceHit | null = null;
  let bestKey: number[] = [];
  for (const h of hits) {
    const r = rank(h);
    if (r < 0) continue;
    const key = [r, h.inTime ? 0 : 1, h.dist ?? 0, h.i];
    const k = key.findIndex((v, j) => v !== bestKey[j]);
    if (!best || (k >= 0 && key[k] < bestKey[k])) {
      best = h;
      bestKey = key;
    }
  }
  return best;
}

/** 知らせる制限速度: 今の道の標識の値が分かればそれ（札と標識の数を食い違わせない）。分からなければ項目の値 */
function shownKmh(h: PoliceHit, limitKmh: number | null): string {
  if (limitKmh !== null) return String(limitKmh);
  const ks = itemKmhs(h.item);
  return ks.length === 1 ? String(ks[0]) : '';
}

/** 対象に入ったときの言葉（limitKmh は今の道の制限速度） */
export function policePhrase(h: PoliceHit, limitKmh: number | null = null): string {
  const it = h.item;
  if (it.t === '可搬') {
    return `今日は、${it.where}${it.route ? `の${it.route}` : ''}で、可搬式オービスの実施予定があります`;
  }
  const kind = `${it.route ? `${it.route}は、` : ''}${it.lines ? '速度取締りの重点路線です' : '速度取締りの重点エリアです'}`;
  const k = shownKmh(h, limitKmh);
  const lim = k ? `。制限速度は${k}キロ` : '';
  const when = it.school
    ? '。登下校の時間帯は特に注意してください'
    : h.inTime
      ? '。今は重点取締りの時間帯です'
      : it.time && it.time.length
        ? `。重点の時間は、${it.time.map(([a, b]) => `${hhmm(a)}から${hhmm(b)}`).join('と')}です`
        : '';
  return kind + lim + when;
}

/** 画面の札の 2 行（1 行目: 何の知らせか・路線名、2 行目: 制限速度と時間帯、または可搬式の場所） */
export function policeBadgeLines(h: PoliceHit, limitKmh: number | null = null): [string, string] {
  const it = h.item;
  if (it.t === '可搬') return ['可搬式オービス予定', `${it.where}${it.route ? ` ${it.route}` : ''}`];
  const k = shownKmh(h, limitKmh);
  const t = it.school ? '登下校時' : (it.time ?? []).map(([a, b]) => `${Math.floor(a / 100)}:${String(a % 100).padStart(2, '0')}-${Math.floor(b / 100)}:${String(b % 100).padStart(2, '0')}`).join(' ');
  return [`取締り重点${it.route ? ` ${it.route}` : ''}`, [k ? `${k}km/h` : '', t].filter(Boolean).join(' ')];
}

/** 画面の札の文（1 行につなげたもの） */
export function policeBadge(h: PoliceHit, limitKmh: number | null = null): string {
  return policeBadgeLines(h, limitKmh).filter(Boolean).join(' ');
}

const REANNOUNCE_MS = 120000; // 出て 2 分たてば、次に入ったときにまた話す

/** 入ったときだけ話す（同じ回に入ったものは 2 つまで） */
export class PoliceAnnouncer {
  private readonly seen = new Map<number, number>(); // 項目 → 最後に中にいた時刻
  update(hits: PoliceHit[], now: number, limitKmh: number | null = null): string[] {
    const out: string[] = [];
    // 可搬式を先に（その日だけの知らせ）
    const sorted = [...hits].sort((a, b) => (a.item.t === b.item.t ? 0 : a.item.t === '可搬' ? -1 : 1));
    for (const h of sorted) {
      const last = this.seen.get(h.i);
      if (last === undefined || now - last > REANNOUNCE_MS) {
        if (out.length >= 2) continue; // 話しきれない分は次の回に（中にいた印も付けない）
        out.push(policePhrase(h, limitKmh));
      }
      this.seen.set(h.i, now);
    }
    return out;
  }
}
