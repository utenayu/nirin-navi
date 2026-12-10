// 模擬走行の道筋（室内での確かめ用。?sim=1）: 指定した地点にいちばん近い一時停止へ、
// 止まる向きに 250 m 手前からまっすぐ近づき、20 m 過ぎて止まる。
import { ruleApplies, type Cell, type Rule } from './engine.ts';
import type { SimPoint } from '../app/useGps.ts';
import { bearing, cumulative, pointAt } from '../route/guide.ts';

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

// ?sim=3: 経路の線に沿って 1 秒ごとに走る。overshootAt（経路の始めからの m）を渡すと、そこで曲がらずに
// 入ってきた向きのまま overshoot m まっすぐ進んで終わる（経路から外れたときの探し直しを確かめる）。
export function simPathAlongRoute(
  coords: [number, number][],
  kmh: number,
  overshootAt?: number,
  overshoot = 200,
): SimPoint[] {
  const cum = cumulative(coords);
  const total = cum[cum.length - 1];
  const step = kmh / 3.6;
  const end = overshootAt === undefined ? total : Math.min(total, overshootAt);
  const out: SimPoint[] = [];
  let heading = 0;
  for (let d = 0; d <= end; d += step) {
    const p = pointAt(coords, cum, d);
    const q = pointAt(coords, cum, Math.min(total, d + 10));
    if (q[0] !== p[0] || q[1] !== p[1]) heading = bearing(p, q);
    out.push({ lon: p[0], lat: p[1], heading, speedKmh: kmh });
  }
  if (overshootAt === undefined) {
    const last = coords[coords.length - 1];
    out.push({ lon: last[0], lat: last[1], heading, speedKmh: 0 });
    return out;
  }
  // 曲がる手前 20 m からの向きで、まっすぐ進む
  const a = pointAt(coords, cum, end - 20);
  const b = pointAt(coords, cum, end);
  const h = bearing(a, b);
  const r = (h * Math.PI) / 180;
  const kx = 111320 * Math.cos((b[1] * Math.PI) / 180);
  const ky = 110574;
  for (let t = step; t <= overshoot; t += step) {
    out.push({ lon: b[0] + (t * Math.sin(r)) / kx, lat: b[1] + (t * Math.cos(r)) / ky, heading: h, speedKmh: kmh });
  }
  return out;
}

// ?sim=4: 指定した地点の近くで、今の区分に効く一方通行の区間（100 m 以上）を選び、禁止の向きに時速 25 km で走る
// （本当の逆走に気づくかを確かめる）。線は禁止の向きの順に並んでいる。
export function simPathAlongOneway(
  cells: Cell[],
  rules: Rule[],
  cls: number,
  lon: number,
  lat: number,
  now = new Date(),
): SimPoint[] {
  const kx = 111320 * Math.cos((lat * Math.PI) / 180);
  const ky = 110574;
  let best: number[] | null = null;
  let bestD = Infinity;
  for (const c of cells) {
    for (const [rid, flat] of c.ow) {
      if (!ruleApplies(rules[rid], cls, now)) continue;
      let len = 0;
      for (let i = 2; i < flat.length; i += 2) len += Math.hypot((flat[i] - flat[i - 2]) * kx, (flat[i + 1] - flat[i - 1]) * ky);
      if (len < 100) continue;
      const d = Math.hypot((flat[0] - lon) * kx, (flat[1] - lat) * ky);
      if (d < bestD) [bestD, best] = [d, flat];
    }
  }
  if (!best) return [];
  const coords: [number, number][] = [];
  for (let i = 0; i < best.length; i += 2) coords.push([best[i], best[i + 1]]);
  return simPathAlongRoute(coords, 25);
}
