// 模擬走行の道筋（室内での確かめ用。?sim=1）: 指定した地点にいちばん近い一時停止へ、
// 止まる向きに 250 m 手前からまっすぐ近づき、20 m 過ぎて止まる。
import { ruleApplies, type Cell, type Rule } from './engine.ts';
import type { SimPoint } from '../app/useGps.ts';

export function simPathToStop(cells: Cell[], lon: number, lat: number, kmh = 25): SimPoint[] {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  const ky = 110574;
  let best: [number, number, number] | null = null;
  let bestD = Infinity;
  for (const c of cells) {
    for (const s of c.stop) {
      const d = Math.hypot((s[0] - lon) * kx, (s[1] - lat) * ky);
      if (d < bestD) [bestD, best] = [d, s];
    }
  }
  if (!best) return [];
  const [slon, slat, brg] = best;
  const r = (brg * Math.PI) / 180;
  const ux = Math.sin(r);
  const uy = Math.cos(r);
  const step = (kmh / 3.6) * 1; // 1 秒ごと
  const out: SimPoint[] = [];
  for (let t = -250; t <= 20; t += step) {
    out.push({ lon: slon + (t * ux) / kx, lat: slat + (t * uy) / ky, heading: brg, speedKmh: kmh });
  }
  return out;
}

// ?sim=2: 指定した地点の近くで、今の車種に当てはまる制限速度の区間（200 m 以上）を選び、
// 線に沿って制限より 15 km/h 速く走る（速度超過の注意を確かめる）。
export function simPathAlongSpeed(
  cells: Cell[],
  rules: Rule[],
  cls: number,
  lon: number,
  lat: number,
  now = new Date(),
): SimPoint[] {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  const ky = 110574;
  let best: { v: number; flat: number[] } | null = null;
  let bestD = Infinity;
  for (const c of cells) {
    for (const [v, rid, flat] of c.spd) {
      if (!ruleApplies(rules[rid], cls, now)) continue;
      let len = 0;
      for (let i = 2; i < flat.length; i += 2) {
        len += Math.hypot((flat[i] - flat[i - 2]) * kx, (flat[i + 1] - flat[i - 1]) * ky);
      }
      if (len < 200) continue;
      const d = Math.hypot((flat[0] - lon) * kx, (flat[1] - lat) * ky);
      if (d < bestD) [bestD, best] = [d, { v, flat }];
    }
  }
  if (!best) return [];
  const kmh = best.v + 15;
  const step = kmh / 3.6; // 1 秒ごと
  const f = best.flat;
  const out: SimPoint[] = [];
  let carry = 0; // この区間の始めから次の点までの距離
  for (let i = 2; i < f.length; i += 2) {
    const dx = (f[i] - f[i - 2]) * kx;
    const dy = (f[i + 1] - f[i - 1]) * ky;
    const segLen = Math.hypot(dx, dy);
    const heading = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
    let t = carry;
    for (; t <= segLen; t += step) {
      const r = segLen > 0 ? t / segLen : 0;
      out.push({ lon: f[i - 2] + (f[i] - f[i - 2]) * r, lat: f[i - 1] + (f[i + 1] - f[i - 1]) * r, heading, speedKmh: kmh });
    }
    carry = t - segLen;
  }
  return out;
}
