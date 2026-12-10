// 名前（施設・駅・地名）で探す。索引は OSM から作った names.json（pipeline/build_names.py）。

import { searchKey } from './normalize.ts';

export interface NamesFile {
  version: string;
  kinds: string[];
  items: [string, number, number, number, string][]; // 名前, 種類, 経度e5, 緯度e5, 読み
}

export interface NameHit {
  name: string;
  kind: string;
  lon: number;
  lat: number;
  meters?: number; // 今いる場所からの直線距離
}

export class NameIndex {
  readonly file: NamesFile;
  private readonly keys: string[];
  private readonly keys2: string[]; // 駅は「名古屋」の名前に「駅」を付けた形でも当てる
  private readonly reads: string[];
  private readonly station: number;

  constructor(file: NamesFile) {
    this.file = file;
    this.station = file.kinds.indexOf('駅');
    this.keys = file.items.map((it) => searchKey(it[0]));
    this.keys2 = file.items.map((it, i) =>
      it[1] === this.station && !this.keys[i].endsWith('駅') ? this.keys[i] + '駅' : '',
    );
    this.reads = file.items.map((it) => searchKey(it[4] ?? ''));
  }

  /** 表示する名前（駅は「〜駅」）。 */
  private label(i: number): string {
    const it = this.file.items[i];
    return this.keys2[i] ? it[0] + '駅' : it[0];
  }

  private static levelOf(k: string, q: string): number {
    if (!k) return 9;
    const at = k.indexOf(q);
    if (at === 0) return k.length === q.length ? 0 : 1;
    return at > 0 ? 2 : 9;
  }

  static async open(url: string): Promise<NameIndex> {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`名前の索引を読めませんでした（${r.status}）`);
    return new NameIndex((await r.json()) as NamesFile);
  }

  /**
   * 名前で探す。並べ方: 完全一致 → 頭が一致 → 途中に含む（読みの頭が一致も同じ段）。同じ段は近い順（pos が無ければ種類の順）。
   */
  search(query: string, pos?: { lon: number; lat: number }, limit = 20): NameHit[] {
    const q = searchKey(query);
    if (!q) return [];
    const kx = pos ? 111320 * Math.cos((pos.lat * Math.PI) / 180) : 0;
    const found: { i: number; level: number; d: number }[] = [];
    const { items } = this.file;
    for (let i = 0; i < items.length; i++) {
      let level = Math.min(NameIndex.levelOf(this.keys[i], q), NameIndex.levelOf(this.keys2[i], q));
      if (level === 9 && this.reads[i] && this.reads[i].startsWith(q)) level = 1;
      if (level === 9) continue;
      const it = items[i];
      const d = pos ? Math.hypot((it[2] / 1e5 - pos.lon) * kx, (it[3] / 1e5 - pos.lat) * 110574) : it[1];
      found.push({ i, level, d });
    }
    found.sort((a, b) => a.level - b.level || a.d - b.d);
    // 同じ名前で 300 m 以内のもの（施設の点と建物の形など）は 1 つにする
    const out: NameHit[] = [];
    for (const { i } of found) {
      const it = items[i];
      const hit: NameHit = { name: this.label(i), kind: this.file.kinds[it[1]] ?? '', lon: it[2] / 1e5, lat: it[3] / 1e5 };
      const ky = 110574;
      const kxh = 111320 * Math.cos((hit.lat * Math.PI) / 180);
      if (out.some((o) => o.name === hit.name && Math.hypot((o.lon - hit.lon) * kxh, (o.lat - hit.lat) * ky) < 300)) continue;
      if (pos) hit.meters = Math.round(Math.hypot((hit.lon - pos.lon) * kx, (hit.lat - pos.lat) * ky));
      out.push(hit);
      if (out.length >= limit) break;
    }
    return out;
  }
}
