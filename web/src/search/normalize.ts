// 検索の文字をそろえる（全角の英数字・記号を半角に、カタカナをひらがなに、空白を除く）。
// 名前の索引と住所の両方で使う。

const KANJI_DIGIT: Record<string, number> = { 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 全角の英数字・記号を半角に、いろいろなハイフンを '-' に、空白を除く。 */
export function toHalf(s: string): string {
  return s
    .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[‐‑‒–—―−ーｰ－]/g, (c, i: number, all: string) => {
      // 長音（ー）はカタカナ・ひらがなの後ろなら残す（「センター」など）
      if (c === 'ー' || c === 'ｰ') {
        const prev = all[i - 1] ?? '';
        if (/[ぁ-ゖァ-ヺ]/.test(prev)) return 'ー';
      }
      return '-';
    })
    .replace(/[\s　]+/g, '');
}

/** 名前を探すための形（半角・小文字・ひらがな）。 */
export function searchKey(s: string): string {
  return toHalf(s)
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** 漢数字（〇〜九十百）を数に。読めなければ NaN。 */
export function kanjiToNumber(s: string): number {
  if (/^\d+$/.test(s)) return Number(s);
  let total = 0;
  let cur = 0;
  for (const c of s) {
    if (c in KANJI_DIGIT) cur = cur * 10 + KANJI_DIGIT[c];
    else if (c === '十') {
      total += (cur || 1) * 10;
      cur = 0;
    } else if (c === '百') {
      total += (cur || 1) * 100;
      cur = 0;
    } else return NaN;
  }
  return total + cur;
}

/** 数を丁目の漢数字に（1 → 一、10 → 十、21 → 二十一）。 */
export function numberToKanji(n: number): string {
  const d = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  if (n <= 0 || n >= 100) return String(n);
  const t = Math.floor(n / 10);
  const o = n % 10;
  return (t ? (t > 1 ? d[t] : '') + '十' : '') + d[o];
}
