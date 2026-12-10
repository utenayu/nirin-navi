// 分割した地図ファイルを丸ごと取り寄せ、その中からタイルを取り出して MapLibre に渡す。
// Cloudflare の静的配信は Range の要求にも全体（200）を返すため、ファイル単位で取る作り。
import { addProtocol } from 'maplibre-gl';
import { PMTiles, type RangeResponse, type Source } from 'pmtiles';
import { lookup, makeIndex, type Index, type Manifest } from './lookup.ts';

export const PROTOCOL = 'nv';

// 取り寄せたファイルを置いておく上限（iPhone SE2 の画面のメモリを食い過ぎないように）。
const KEEP_BYTES = 96 * 1024 * 1024;

class WholeFileSource implements Source {
  constructor(private readonly url: string, private readonly buf: ArrayBuffer) {}
  getKey(): string {
    return this.url;
  }
  async getBytes(offset: number, length: number): Promise<RangeResponse> {
    return { data: this.buf.slice(offset, offset + length) };
  }
}

interface Held {
  archive: Promise<PMTiles>;
  bytes: number;
  used: number;
}

export interface ShardStats {
  files: number;
  bytes: number;
  fetched: number;
  fetchedBytes: number;
}

export class ShardStore {
  private readonly held = new Map<string, Held>();
  private counter = 0;
  readonly stats: ShardStats = { files: 0, bytes: 0, fetched: 0, fetchedBytes: 0 };

  constructor(readonly baseUrl: string, readonly index: Index) {}

  static async open(baseUrl: string): Promise<ShardStore> {
    const res = await fetch(new URL('manifest.json', baseUrl), { cache: 'no-cache' });
    if (!res.ok) throw new Error(`地図の目録を読めませんでした（${res.status}）`);
    return new ShardStore(baseUrl, makeIndex((await res.json()) as Manifest));
  }

  get manifest(): Manifest {
    return this.index.manifest;
  }

  private sizeOf(file: string): number {
    if (file === this.manifest.base) return this.manifest.base_bytes;
    for (const s of Object.values(this.manifest.shards)) if (s.file === file) return s.bytes;
    return 0;
  }

  private archive(file: string): Promise<PMTiles> {
    const h = this.held.get(file);
    if (h) {
      h.used = ++this.counter;
      return h.archive;
    }
    const url = new URL(file, this.baseUrl).href;
    const archive = (async () => {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`地図のファイルを読めませんでした（${res.status} ${file}）`);
      const buf = await res.arrayBuffer();
      this.stats.fetched++;
      this.stats.fetchedBytes += buf.byteLength;
      return new PMTiles(new WholeFileSource(url, buf));
    })();
    const entry: Held = { archive, bytes: this.sizeOf(file), used: ++this.counter };
    this.held.set(file, entry);
    // 失敗したものは残さない（次の要求で取り直す）。
    archive.catch(() => {
      if (this.held.get(file) === entry) this.held.delete(file);
      this.recount();
    });
    this.recount();
    this.prune(file);
    return archive;
  }

  private recount(): void {
    let bytes = 0;
    for (const h of this.held.values()) bytes += h.bytes;
    this.stats.files = this.held.size;
    this.stats.bytes = bytes;
  }

  // 上限を超えたら、使っていない順に手放す（基本の 1 枚と今使うものは残す）。
  private prune(keep: string): void {
    while (this.stats.bytes > KEEP_BYTES) {
      let oldest: string | null = null;
      let min = Infinity;
      for (const [f, h] of this.held) {
        if (f === keep || f === this.manifest.base) continue;
        if (h.used < min) {
          min = h.used;
          oldest = f;
        }
      }
      if (!oldest) break;
      this.held.delete(oldest);
      this.recount();
    }
  }

  async tile(z: number, x: number, y: number, signal?: AbortSignal): Promise<Uint8Array> {
    const file = lookup(this.index, z, x, y);
    if (!file) return new Uint8Array(0);
    const archive = await this.archive(file);
    const r = await archive.getZxy(z, x, y, signal);
    return r ? new Uint8Array(r.data) : new Uint8Array(0);
  }
}

const TILE_RE = new RegExp(`^${PROTOCOL}://(\\d+)/(\\d+)/(\\d+)$`);

export function registerProtocol(store: ShardStore): void {
  addProtocol(PROTOCOL, async (params, abort) => {
    const m = TILE_RE.exec(params.url);
    if (!m) throw new Error(`タイルの指定の形が違います: ${params.url}`);
    const data = await store.tile(+m[1], +m[2], +m[3], abort.signal);
    abort.signal.throwIfAborted();
    return { data };
  });
}
