// 交通規制の升のデータを、現在地のまわり（3×3 升）だけ取り寄せて持つ。
import type { Cell, Rule } from './engine.ts';

export interface AlertManifest {
  version: number;
  cell: number; // 升の大きさ（度）
  source: { jartic: string; graph_core_sha256: string };
  rules: Rule[];
  cells: Record<string, { file: string; bytes: number }>;
  counts: Record<string, number>;
}

const KEEP = 25; // 手元に置く升の数

export class AlertStore {
  private readonly cells = new Map<string, { cell: Promise<Cell | null>; used: number }>();
  private counter = 0;

  private constructor(
    readonly base: string,
    readonly manifest: AlertManifest,
  ) {}

  static async open(base: string): Promise<AlertStore> {
    const res = await fetch(new URL('manifest.json', base), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`交通規制の目録を読めませんでした（${res.status}）`);
    return new AlertStore(base, (await res.json()) as AlertManifest);
  }

  get rules(): Rule[] {
    return this.manifest.rules;
  }

  private load(key: string): Promise<Cell | null> {
    const hit = this.cells.get(key);
    if (hit) {
      hit.used = ++this.counter;
      return hit.cell;
    }
    const info = this.manifest.cells[key];
    const cell = info
      ? fetch(new URL(info.file, this.base)).then((r) => {
          if (!r.ok) throw new Error(`交通規制の升を読めませんでした（${r.status} ${key}）`);
          return r.json() as Promise<Cell>;
        })
      : Promise.resolve(null);
    const entry = { cell, used: ++this.counter };
    this.cells.set(key, entry);
    cell.catch(() => {
      if (this.cells.get(key) === entry) this.cells.delete(key);
    });
    if (this.cells.size > KEEP) {
      let oldest: string | null = null;
      let min = Infinity;
      for (const [k, v] of this.cells) if (v.used < min) [min, oldest] = [v.used, k];
      if (oldest) this.cells.delete(oldest);
    }
    return cell;
  }

  // 現在地のまわりの升。まだ取り寄せ中のものは待たずに、そろっている分だけ返す（null は升が無い）。
  around(lon: number, lat: number): { ready: Cell[]; pending: Promise<unknown> | null } {
    const s = this.manifest.cell;
    const ix = Math.floor(lon / s);
    const iy = Math.floor(lat / s);
    const ready: Cell[] = [];
    const waits: Promise<unknown>[] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const key = `${ix + dx}_${iy + dy}`;
        const p = this.load(key);
        const done = this.done.get(key);
        if (done !== undefined) {
          if (done) ready.push(done);
        } else {
          waits.push(
            p.then(
              (c) => this.done.set(key, c),
              () => undefined,
            ),
          );
        }
      }
    }
    // 手放した升の結果も消す
    for (const k of this.done.keys()) if (!this.cells.has(k)) this.done.delete(k);
    return { ready, pending: waits.length ? Promise.all(waits) : null };
  }

  private readonly done = new Map<string, Cell | null>();
}
