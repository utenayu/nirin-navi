// QR コードの黒い升を SVG の線（path）にする。部品は qrcode-generator 1.4.4（MIT。無線アプリと同じ）。
// innerHTML を使わずに React の <path> で描くため、升の並びだけを取り出す。
import qrcode from 'qrcode-generator';

export interface QrShape {
  size: number; // 1 辺の升の数（まわりの余白を含む）
  d: string; // 黒い升をつないだ path
}

/** 文字を QR にする（誤り訂正 M・型番は自動）。margin は余白の升の数（読み取りには 4 が要る） */
export function qrShape(text: string, margin = 4): QrShape {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const parts: string[] = [];
  for (let r = 0; r < n; r++) {
    // 横に続く黒い升は 1 つの長方形にまとめる（線の数を減らす）
    let c = 0;
    while (c < n) {
      if (!qr.isDark(r, c)) {
        c++;
        continue;
      }
      let e = c;
      while (e < n && qr.isDark(r, e)) e++;
      parts.push(`M${c + margin} ${r + margin}h${e - c}v1h${c - e}z`);
      c = e;
    }
  }
  return { size: n + margin * 2, d: parts.join('') };
}
