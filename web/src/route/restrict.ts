// JARTIC の一方通行・通行止め（pipeline/jartic.py の segments.json）から、経路探索で通れない辺の表を作る。
// 規制は区分（原付一種など）と時刻（7〜9 時など）で効くかが変わるので、探すときの時刻で決める。

import { ruleApplies, type Rule } from '../alerts/engine.ts';
import { F_REVERSED, type Graph } from './graph.ts';

export interface SegmentsJson {
  source: { graph_core_sha256?: string };
  rules: Rule[];
  /** [区間, 向き, 規則]。向きが +1 なら区間の形の順（seg_first → seg_last）が通れない向き、-1 なら逆 */
  oneway: [number, number, number][];
  /** [区間, 規則]。両方向とも通れない */
  closure: [number, number][];
}

export interface Blocked {
  blocked: Uint8Array;
  edges: number; // 通れなくした辺の数
}

/** 区間ごとの通れない向き（1 = 形の順が通れない・2 = 逆順が通れない・3 = 両方）。区分と時刻で効く規制だけ。 */
export function segmentBits(seg: SegmentsJson, clsMask: number, now: Date): Uint8Array {
  const active = seg.rules.map((r) => ruleApplies(r, clsMask, now));
  let nSeg = 0;
  for (const [s] of seg.oneway) nSeg = Math.max(nSeg, s + 1);
  for (const [s] of seg.closure) nSeg = Math.max(nSeg, s + 1);
  const segBits = new Uint8Array(nSeg);
  for (const [s, sign, rid] of seg.oneway) if (active[rid]) segBits[s] |= sign > 0 ? 1 : 2;
  for (const [s, rid] of seg.closure) if (active[rid]) segBits[s] |= 3;
  return segBits;
}

/** 区分の印（F_MOPED など）と時刻で効く規制から、通れない辺の表を作る。 */
export function blockedEdges(g: Graph, seg: SegmentsJson, clsMask: number, now: Date): Blocked {
  const segBits = segmentBits(seg, clsMask, now);
  const nSeg = segBits.length;
  const { edgeSeg, edgeFlags } = g;
  const blocked = new Uint8Array(edgeSeg.length);
  let edges = 0;
  for (let e = 0; e < edgeSeg.length; e++) {
    const s = edgeSeg[e];
    if (s >= nSeg) continue;
    const bits = segBits[s];
    if (!bits) continue;
    if (bits & (edgeFlags[e] & F_REVERSED ? 2 : 1)) {
      blocked[e] = 1;
      edges++;
    }
  }
  return { blocked, edges };
}
