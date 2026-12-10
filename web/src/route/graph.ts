// 経路探索用の道路網（NVG0）の読み出し。形は pipeline/graph_format.py と同じ。

export interface GraphMeta {
  format: string;
  nodes: number;
  edges: number;
  segments: number;
  bbox: number[];
  flags: Record<string, number>;
  class_shift: number;
  highway_class: Record<string, number>;
  arrays: { name: string; dtype: string; count: number }[];
}

export interface Graph {
  meta: GraphMeta;
  nodeLon: Int32Array;
  nodeLat: Int32Array;
  csrOffset: Uint32Array;
  edgeTo: Uint32Array;
  edgeLenDm: Uint32Array;
  edgeFlags: Uint16Array;
  edgeSpeed: Uint8Array;
  edgeSeg: Uint32Array;
  segFirst: Uint32Array;
  segLast: Uint32Array;
  shapeLon: Int32Array;
  shapeLat: Int32Array;
}

export const F_MOPED = 1 << 0;
export const F_SMALL = 1 << 1;
export const F_MOTO = 1 << 2;
export const F_MOTORWAY = 1 << 3;
export const F_TOLL = 1 << 4;
export const F_REVERSED = 1 << 6;
/** 道路の種類の番号が入る位置（pipeline/graph_format.py の CLASS_SHIFT・HIGHWAY_CLASS と同じ） */
export const CLASS_SHIFT = 8;
export const roadClass = (flags: number): number => (flags >> CLASS_SHIFT) & 15;
/** ランプ（motorway_link・trunk_link・primary_link・secondary_link・tertiary_link は偶数の 2〜10） */
export const isLinkClass = (c: number): boolean => c >= 2 && c <= 10 && c % 2 === 0;

type Ctor = { new (buf: ArrayBuffer, off: number, n: number): ArrayLike<number>; BYTES_PER_ELEMENT: number };
const CTORS: Record<string, Ctor> = {
  int32: Int32Array, uint32: Uint32Array, uint16: Uint16Array, uint8: Uint8Array,
};

/** gzip なら解く（配信側が Content-Encoding で既に解いている場合もあるので、先頭の印で見分ける）。 */
export async function maybeGunzip(buf: ArrayBuffer): Promise<ArrayBuffer> {
  const head = new Uint8Array(buf, 0, 2);
  if (head[0] !== 0x1f || head[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return await new Response(stream).arrayBuffer();
}

export function parseGraph(buf: ArrayBuffer): Graph {
  const magic = new TextDecoder().decode(new Uint8Array(buf, 0, 4));
  if (magic !== 'NVG0') throw new Error('道路網のファイルではありません');
  const hl = new DataView(buf).getUint32(4, true);
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 8, hl))) as GraphMeta;
  let pos = 8 + hl;
  const out: Record<string, ArrayLike<number>> = {};
  for (const a of meta.arrays) {
    pos += (8 - (pos % 8)) % 8;
    const C = CTORS[a.dtype];
    if (!C) throw new Error(`知らない型 ${a.dtype}`);
    out[a.name] = new C(buf, pos, a.count);
    pos += a.count * C.BYTES_PER_ELEMENT;
  }
  return {
    meta,
    nodeLon: out.node_lon as Int32Array,
    nodeLat: out.node_lat as Int32Array,
    csrOffset: out.csr_offset as Uint32Array,
    edgeTo: out.edge_to as Uint32Array,
    edgeLenDm: out.edge_len_dm as Uint32Array,
    edgeFlags: out.edge_flags as Uint16Array,
    edgeSpeed: out.edge_speed as Uint8Array,
    edgeSeg: out.edge_seg as Uint32Array,
    // 線の形は別のファイル（shape）。核だけ読んだときは空にする
    segFirst: (out.seg_first as Uint32Array) ?? new Uint32Array(0),
    segLast: (out.seg_last as Uint32Array) ?? new Uint32Array(0),
    shapeLon: (out.shape_lon as Int32Array) ?? new Int32Array(0),
    shapeLat: (out.shape_lat as Int32Array) ?? new Int32Array(0),
  };
}
