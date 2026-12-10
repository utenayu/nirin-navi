// QR でアプリを教える板（無線アプリの「QRでアプリを配る」と同じ考え方）。相手のスマホの標準カメラで読み取ってもらい、
// ブラウザで開いてホーム画面に追加してもらう。URL を写す・共有する（共有の機能がある端末）こともできる。
import { useMemo, useState } from 'react';
import { qrShape } from './qr.ts';

export function ShareSheet({ url, onClose }: { url: string; onClose: () => void }) {
  const qr = useMemo(() => qrShape(url), [url]);
  const [msg, setMsg] = useState<string | null>(null);
  const canShare = typeof navigator.share === 'function';
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setMsg('URL を写しました');
    } catch {
      setMsg('写せませんでした。下の URL を長押しして写してください');
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: 'Go2（二輪のナビ）', url });
    } catch (e) {
      // 利用者が取り消したときは何も言わない
      if (!(e instanceof DOMException && e.name === 'AbortError')) setMsg('共有できませんでした');
    }
  };
  return (
    <div className="sheet share-sheet" role="dialog" aria-label="QRでアプリを教える">
      <p className="sheet-title">QRでアプリを教える</p>
      <p className="note">相手のスマホの標準カメラで、この QR を読み取ってもらいます。</p>
      <div className="qr-box">
        <svg viewBox={`0 0 ${qr.size} ${qr.size}`} role="img" aria-label="アプリの QR コード" shapeRendering="crispEdges">
          <rect width={qr.size} height={qr.size} fill="#fff" />
          <path d={qr.d} fill="#000" />
        </svg>
      </div>
      <p className="share-url">{url}</p>
      <div className="row">
        <button type="button" className="btn" onClick={() => void copy()}>
          URL を写す
        </button>
        {canShare && (
          <button type="button" className="btn" onClick={() => void share()}>
            共有する
          </button>
        )}
      </div>
      {msg && <p className="note">{msg}</p>}
      <div className="share-steps">
        <p>
          <b>iPhone</b>：Safari で開き、共有ボタン →「ホーム画面に追加」
        </p>
        <p>
          <b>Android</b>：Chrome で開き、メニュー →「ホーム画面に追加」または「アプリをインストール」
        </p>
        <p className="note">登録や料金はいりません。初めて開くときはインターネットにつながっている必要があります。</p>
      </div>
      <button type="button" className="btn big" onClick={onClose}>
        閉じる
      </button>
    </div>
  );
}
