// 住所で探す（位置参照情報から作った索引。pipeline/build_address.py）。
// towns.json（市区町村と町字）は最初に読み、街区は市区町村ごとのファイルを探すときに取り寄せる。
// 読める書き方の例: 「名古屋市中区栄3-5-1」「中区栄三丁目5番1号」「愛知県豊田市トヨタ町1」「栄3」

import { kanjiToNumber, numberToKanji, toHalf } from './normalize.ts';

export interface TownsIndex {
  version: string;
  source: string;
  cities: [string, string, number, number, number][]; // コード, 名前, 経度e5, 緯度e5, 街区の数
  towns: [number, string, number, number][]; // 市の番号, 町字, 経度e5, 緯度e5
}

interface CityBlocks {
  t: Record<string, [string, number, number][]>;
}

export interface AddressHit {
  label: string; // 表示する住所
  lon: number;
  lat: number;
  level: 'city' | 'town' | 'block';
  note?: string; // 例: 「5番は見つからないので町の中心」
}

interface Town {
  city: number;
  name: string; // 索引のまま（小字は空白区切り）
  flat: string; // 空白を除いた形（照合用）
  base: string; // 「栄三丁目」→「栄」。丁目が無ければ flat と同じ
  chome: number; // 丁目の数（無ければ 0）
  lon: number;
  lat: number;
}

const CHOME = /^(.*?)([〇一二三四五六七八九十百]+)丁目$/;

export class AddressIndex {
  readonly idx: TownsIndex;
  private readonly base: string;
  private readonly towns: Town[];
  private readonly byCity: Town[][];
  private readonly aliases: [string, number][]; // 照合する市の書き方 → 市の番号（長い順）
  private readonly blocks = new Map<string, Promise<CityBlocks>>();

  constructor(idx: TownsIndex, base: string) {
    this.idx = idx;
    this.base = base;
    this.byCity = idx.cities.map(() => []);
    this.towns = idx.towns.map(([ci, name, x, y]) => {
      const flat = name.replace(/\s+/g, '');
      const m = CHOME.exec(flat);
      const t: Town = {
        city: ci, name, flat,
        base: m ? m[1] : flat,
        chome: m ? kanjiToNumber(m[2]) : 0,
        lon: x / 1e5, lat: y / 1e5,
      };
      this.byCity[ci].push(t);
      return t;
    });
    const al: [string, number][] = [];
    idx.cities.forEach(([, name], i) => {
      al.push([name, i]);
      const ward = /^.+?市(.+区)$/.exec(name); // 名古屋市中区 → 中区
      if (ward) al.push([ward[1], i]);
      const gun = /^.+?郡(.+)$/.exec(name); // 愛知郡東郷町 → 東郷町
      if (gun) al.push([gun[1], i]);
    });
    // 「中区」のように 2 つ以上の市に当たる書き方は使わない
    const count = new Map<string, number>();
    for (const [a] of al) count.set(a, (count.get(a) ?? 0) + 1);
    this.aliases = al.filter(([a]) => count.get(a) === 1).sort((p, q) => q[0].length - p[0].length);
  }

  static async open(base: string): Promise<AddressIndex> {
    const r = await fetch(`${base}towns.json`);
    if (!r.ok) throw new Error(`住所の索引を読めませんでした（${r.status}）`);
    return new AddressIndex((await r.json()) as TownsIndex, base);
  }

  private cityName(i: number): string {
    return this.idx.cities[i][1];
  }

  private loadBlocks(code: string): Promise<CityBlocks> {
    let p = this.blocks.get(code);
    if (!p) {
      p = fetch(`${this.base}c/${code}.json`).then((r) => {
        if (!r.ok) throw new Error(`街区のデータを読めませんでした（${r.status}）`);
        return r.json() as Promise<CityBlocks>;
      });
      p.catch(() => this.blocks.delete(code));
      this.blocks.set(code, p);
    }
    return p;
  }

  /** 町字を rest の頭から探す。いちばん長く当たった町字（市が違えば複数）と残りの文字。 */
  private matchTown(cands: Town[], rest: string): { towns: Town[]; rest: string } | null {
    let len = 0;
    let found: Town[] = [];
    // 1) 丁目を数字で書いたもの（「栄3-5」「栄3丁目」「栄3」）。「あま市栄」より「栄三丁目」を先に当てる
    const m = /^(.+?)(\d+)(?:丁目|-|$)(.*)$/.exec(rest);
    if (m) {
      const name = m[1] + numberToKanji(Number(m[2])) + '丁目';
      found = cands.filter((x) => x.flat === name);
      if (found.length) return { towns: found, rest: m[3] };
    }
    // 2) 索引の書き方そのまま（「栄三丁目」「三箇町中畑」）。長いものを優先
    for (const t of cands) {
      if (!rest.startsWith(t.flat)) continue;
      if (t.flat.length > len) {
        len = t.flat.length;
        found = [t];
      } else if (t.flat.length === len) found.push(t);
    }
    if (found.length) return { towns: found, rest: rest.slice(len) };
    return null;
  }

  /** 残りの文字から街区（番・番地）を取り出す。「5-1」「5番1号」「五番」→ '5' */
  static blockOf(rest: string): string | null {
    const s = rest.replace(/^[-の]/, '');
    const m = /^(\d+)/.exec(s) ?? /^([〇一二三四五六七八九十百]+)番/.exec(s);
    if (!m) return null;
    const n = kanjiToNumber(m[1]);
    return Number.isNaN(n) ? null : String(n);
  }

  private async townHit(town: Town, rest: string): Promise<AddressHit> {
    const label = this.cityName(town.city) + town.flat;
    const blk = AddressIndex.blockOf(rest);
    if (!blk) return { label, lon: town.lon, lat: town.lat, level: 'town' };
    try {
      const data = await this.loadBlocks(this.idx.cities[town.city][0]);
      const list = data.t[town.name] ?? [];
      // 「35第4」のような数字だけでない番号は、残りの文字そのままで先に探す
      const raw = rest.replace(/^[-の]/, '').replace(/(番地?|号).*$/, '');
      const b = list.find((x) => x[0] === raw) ?? list.find((x) => x[0] === blk);
      if (b) return { label: `${label}${b[0]}番`, lon: b[1] / 1e5, lat: b[2] / 1e5, level: 'block' };
      // 無ければ番号のいちばん近い街区（地番の地域は番号が飛び飛び）
      let near: [string, number, number] | null = null;
      for (const x of list) {
        const d = Math.abs(parseInt(x[0], 10) - Number(blk));
        if (!Number.isNaN(d) && (!near || d < Math.abs(parseInt(near[0], 10) - Number(blk)))) near = x;
      }
      if (near) {
        return { label: `${label}${near[0]}番`, lon: near[1] / 1e5, lat: near[2] / 1e5, level: 'block', note: `${blk}番が無いので近い番号` };
      }
      return { label, lon: town.lon, lat: town.lat, level: 'town', note: `${blk}番は見つからないので町の中心` };
    } catch {
      return { label, lon: town.lon, lat: town.lat, level: 'town', note: '番地を読めないので町の中心' };
    }
  }

  /** 住所を探す。当たりを最大 limit 件（よく当たる順）。 */
  async search(query: string, limit = 10): Promise<AddressHit[]> {
    let s = toHalf(query).replace(/^〒?\d{3}-?\d{4}/, '').replace(/^愛知県/, '');
    if (!s) return [];
    let city = -1;
    let cands = this.towns;
    for (const [a, i] of this.aliases) {
      if (s.startsWith(a)) {
        city = i;
        s = s.slice(a.length);
        cands = this.byCity[i];
        break;
      }
    }
    if (city < 0) {
      // 区に分かれた市（「名古屋市栄3」）: その市のすべての区の町字から探す
      const m = /^(.+?市)/.exec(s);
      const wards = m ? this.idx.cities.map((c, i) => (c[1].startsWith(m[1]) && c[1] !== m[1] ? i : -1)).filter((i) => i >= 0) : [];
      if (m && wards.length) {
        s = s.slice(m[1].length);
        cands = wards.flatMap((i) => this.byCity[i]);
      }
    }
    const hit = s ? this.matchTown(cands, s) : null;
    if (hit) {
      return Promise.all(hit.towns.slice(0, limit).map((t) => this.townHit(t, hit.rest)));
    }
    const out: AddressHit[] = [];
    if (city >= 0 && !s) {
      const c = this.idx.cities[city];
      out.push({ label: c[1], lon: c[2] / 1e5, lat: c[3] / 1e5, level: 'city' });
    }
    // 町字の頭が合うもの（「栄」→ 栄一丁目〜、どの市でも）
    if (s) {
      for (const t of cands) {
        if (t.flat.startsWith(s) || (t.base === s && t.chome)) {
          out.push({ label: this.cityName(t.city) + t.flat, lon: t.lon, lat: t.lat, level: 'town' });
          if (out.length >= limit) break;
        }
      }
    }
    return out.slice(0, limit);
  }
}
