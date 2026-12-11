// 端末の方位（コンパス）。止まっていて GPS の向きが無い・古いとき、自分の印の向きに使う（2026-12-11 ユーザー指示）。
// iPhone（Safari）は deviceorientation の webkitCompassHeading（北 0・時計回り）。押した操作の中で許可を求める必要がある。
// Android（Chrome）は deviceorientationabsolute の alpha（反時計回り）から 360 - alpha。
// 画面を横にしたときは、画面の向きの角度（window.orientation。無ければ screen.orientation.angle）を足して画面の上の向きにする
// （ArcGIS の例・AR.js #165 と同じ直し方。端末を立てた状態で合うかは実機で未確認）。

type OrientationLike = { webkitCompassHeading?: number | null; alpha: number | null; absolute?: boolean };

/** 画面の向きの角度（度。縦 0・横 90 / -90 / 270） */
export function screenAngle(): number {
  const w = (window as unknown as { orientation?: number }).orientation;
  if (typeof w === 'number' && Number.isFinite(w)) return w;
  return screen.orientation?.angle ?? 0;
}

/** 方位の出来事から、画面の上が向いている方位（北 0・時計回り・0〜360）。読めなければ null */
export function headingOf(e: OrientationLike, angle: number): number | null {
  let h: number | null = null;
  const wk = e.webkitCompassHeading;
  if (typeof wk === 'number' && Number.isFinite(wk) && wk >= 0) h = wk;
  else if (e.absolute && e.alpha !== null && Number.isFinite(e.alpha)) h = 360 - e.alpha;
  if (h === null) return null;
  return (((h + angle) % 360) + 360) % 360;
}

/** 2 つの方位の差（度。0〜180） */
export function angleDiff(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

const MIN_STEP = 3; // これより小さい変化は知らせない（印が細かく震えないように）
const MIN_MS = 100; // 知らせるのは最大で 1 秒に 10 回

let current: number | null = null;
let lastAt = 0;
let listening = false;
const subs = new Set<(h: number) => void>();

function onEvent(e: Event): void {
  const h = headingOf(e as unknown as OrientationLike, screenAngle());
  if (h === null) return;
  const now = performance.now();
  if (current !== null && (angleDiff(h, current) < MIN_STEP || now - lastAt < MIN_MS)) return;
  current = h;
  lastAt = now;
  for (const f of subs) f(h);
}

/** 方位を読み始める。iPhone は押した操作の中で呼ぶ（許可を求める画面が出る）。読めない端末では何もしない */
export function startCompass(): void {
  if (listening || typeof window === 'undefined') return;
  const D = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  if (!D) return;
  const go = () => {
    if (listening) return;
    listening = true;
    const absolute = 'ondeviceorientationabsolute' in (window as object);
    window.addEventListener(absolute ? 'deviceorientationabsolute' : 'deviceorientation', onEvent);
  };
  if (typeof D.requestPermission === 'function') {
    D.requestPermission().then(
      (r) => {
        if (r === 'granted') go();
      },
      () => {},
    );
  } else go();
}

/** 今の方位（読めていなければ null） */
export function compassHeading(): number | null {
  return current;
}

/** 方位が変わったら呼ぶ。戻り値で止める */
export function onCompass(f: (h: number) => void): () => void {
  subs.add(f);
  return () => {
    subs.delete(f);
  };
}
