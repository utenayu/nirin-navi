// 日本の祝日（国民の祝日に関する法律）。規制の曜日コードの「休日」の判定に使う。
// 春分・秋分の日は 1980〜2099 年に使える近似式（国立天文台の公表値と一致する範囲）で求める。
// 試験: test/holidays.test.ts（内閣府の公表した 2026 年の祝日と照合）

function nthMonday(year: number, month: number, n: number): number {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0=日
  const offset = (8 - first) % 7; // 最初の月曜までの日数
  return 1 + offset + (n - 1) * 7;
}

function vernal(year: number): number {
  return Math.floor(20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
}

function autumnal(year: number): number {
  return Math.floor(23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4));
}

function key(m: number, d: number): number {
  return m * 100 + d;
}

const cache = new Map<number, Set<number>>();

// その年の祝日（振替休日・国民の休日を含む）を月*100+日の集合で返す。
export function holidaysOf(year: number): Set<number> {
  const hit = cache.get(year);
  if (hit) return hit;
  const base = new Set<number>([
    key(1, 1),
    key(1, nthMonday(year, 1, 2)), // 成人の日
    key(2, 11),
    key(2, 23), // 天皇誕生日（2020 年以降）
    key(3, vernal(year)),
    key(4, 29),
    key(5, 3),
    key(5, 4),
    key(5, 5),
    key(7, nthMonday(year, 7, 3)), // 海の日
    key(8, 11), // 山の日
    key(9, nthMonday(year, 9, 3)), // 敬老の日
    key(9, autumnal(year)),
    key(10, nthMonday(year, 10, 2)), // スポーツの日
    key(11, 3),
    key(11, 23),
  ]);
  const out = new Set(base);
  const isBase = (d: Date) => base.has(key(d.getUTCMonth() + 1, d.getUTCDate()));
  // 振替休日: 祝日が日曜なら、その後の最初の祝日でない日
  for (const k of base) {
    const d = new Date(Date.UTC(year, Math.floor(k / 100) - 1, k % 100));
    if (d.getUTCDay() !== 0) continue;
    const x = new Date(d);
    do x.setUTCDate(x.getUTCDate() + 1);
    while (isBase(x));
    if (x.getUTCFullYear() === year) out.add(key(x.getUTCMonth() + 1, x.getUTCDate()));
  }
  // 国民の休日: 前日と翌日が祝日の平日（敬老の日と秋分の日の間など）
  for (let m = 1; m <= 12; m++) {
    for (let d = 1; d <= 31; d++) {
      const t = new Date(Date.UTC(year, m - 1, d));
      if (t.getUTCMonth() !== m - 1) break;
      if (out.has(key(m, d)) || t.getUTCDay() === 0) continue;
      const prev = new Date(t);
      prev.setUTCDate(d - 1);
      const next = new Date(t);
      next.setUTCDate(d + 1);
      if (isBase(prev) && isBase(next)) out.add(key(m, d));
    }
  }
  cache.set(year, out);
  return out;
}

// 日本時間の日付が祝日か。y/m/d は日本時間の年月日。
export function isHoliday(y: number, m: number, d: number): boolean {
  return holidaysOf(y).has(key(m, d));
}
