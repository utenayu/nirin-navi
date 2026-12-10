// 地図・道路網などのデータの版（段階 4）。
// 公開先では data/<版>/… に置き、data/current.json が今の版とファイルの一覧を持つ（scripts/stamp.mjs が作る）。
// 使う版の決め方:
//  1. 端末に全部保存した版があれば、それを使う（電波が無い所でも欠けない）。新しい版が出ていれば「保存し直す」を勧める
//  2. 無ければ公開先の今の版を使う（見た所だけサービスワーカーが保存する）
//  3. current.json が無い（開発用のサーバー）ときは data/ をそのまま使う

export interface DataCurrent {
  version: string;
  label: string;
  bytes: number;
  built: string;
  files: [string, number][];
}

export interface SavedData {
  version: string;
  label: string;
  bytes: number;
  at: string; // 保存し終えた時刻（ISO）
}

export interface DataChoice {
  root: string; // データの元の URL（…/data/<版>/ または …/data/）
  version: string | null;
  label: string | null;
  latest: DataCurrent | null; // 公開先の今の版（取れなかったら null）
  saved: SavedData | null; // 端末に全部保存した版
}

export const SAVED_KEY = 'go2:saved';
export const DATA_CACHE_PREFIX = 'go2-data-';
const CURRENT_MS = 4000;

export function readSaved(): SavedData | null {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED_KEY) ?? 'null');
    return v && typeof v.version === 'string' ? (v as SavedData) : null;
  } catch {
    return null;
  }
}

async function fetchCurrent(appBase: string): Promise<DataCurrent | null> {
  const ctl = new AbortController();
  const timer = window.setTimeout(() => ctl.abort(), CURRENT_MS);
  try {
    const r = await fetch(new URL('data/current.json', appBase), { cache: 'no-store', signal: ctl.signal });
    if (!r.ok) return null;
    const d = (await r.json()) as DataCurrent;
    return typeof d.version === 'string' && Array.isArray(d.files) ? d : null;
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

/** 保存した版が、端末の保存場所に本当に残っているか（OS に消されていないか）。 */
async function savedIntact(s: SavedData): Promise<boolean> {
  if (!('caches' in window)) return false;
  try {
    if (!(await caches.has(DATA_CACHE_PREFIX + s.version))) return false;
    const c = await caches.open(DATA_CACHE_PREFIX + s.version);
    return (await c.keys()).length > 0;
  } catch {
    return false;
  }
}

/** 使う版を決める。保存した版があれば current.json を待たずに決める（電波が弱い所で待たせない）。 */
export async function chooseData(appBase: string): Promise<DataChoice> {
  let saved = readSaved();
  if (saved && !(await savedIntact(saved))) {
    localStorage.removeItem(SAVED_KEY);
    saved = null;
  }
  const root = (v: string | null) => new URL(v ? `data/${v}/` : 'data/', appBase).href;
  if (saved) {
    return { root: root(saved.version), version: saved.version, label: saved.label, latest: null, saved };
  }
  const latest = await fetchCurrent(appBase);
  return { root: root(latest?.version ?? null), version: latest?.version ?? null, label: latest?.label ?? null, latest, saved: null };
}

/** 公開先の今の版を確かめる（保存した版を使っているときに、新しい版が出ていないか）。 */
export function checkLatest(appBase: string): Promise<DataCurrent | null> {
  return fetchCurrent(appBase);
}

/** 使っている版・保存した版以外のデータの保存場所を消す（古い月の分が残らないように）。 */
export async function pruneDataCaches(keep: (string | null)[]): Promise<number> {
  if (!('caches' in window)) return 0;
  let n = 0;
  for (const key of await caches.keys()) {
    if (key.startsWith(DATA_CACHE_PREFIX) && !keep.some((v) => v && key === DATA_CACHE_PREFIX + v)) {
      await caches.delete(key);
      n++;
    }
  }
  return n;
}

export interface SaveProgress {
  done: number; // 済んだバイト数
  total: number;
  files: number;
  totalFiles: number;
}

/**
 * 版 cur のデータを全部、端末の保存場所へ入れる。済んだ物は飛ばす（途中で止まっても続きから）。
 * 失敗したら最初の理由で止まる（保存済みの印は付けない）。
 */
export async function saveAll(
  appBase: string,
  cur: DataCurrent,
  onProgress: (p: SaveProgress) => void,
  signal?: AbortSignal,
): Promise<SavedData> {
  if (!('caches' in window)) throw new Error('この端末はデータを保存できません');
  // 消されにくくする（ホーム画面に追加したアプリは認められやすい）。断られても保存は続ける
  try {
    await navigator.storage?.persist?.();
  } catch {
    // 無視
  }
  const cache = await caches.open(DATA_CACHE_PREFIX + cur.version);
  const total = cur.bytes;
  let done = 0;
  let files = 0;
  const queue = [...cur.files];
  const report = () => onProgress({ done, total, files, totalFiles: cur.files.length });
  report();
  // 3 本ずつ並べて取り寄せる。1 本が失敗したら残りも止める
  let failed = false;
  const worker = async () => {
    try {
      await pull();
    } catch (e) {
      failed = true;
      throw e;
    }
  };
  const pull = async () => {
    for (;;) {
      if (failed) return;
      if (signal?.aborted) throw new Error('止めました');
      const item = queue.shift();
      if (!item) return;
      const [rel, bytes] = item;
      const url = new URL(`data/${cur.version}/${rel}`, appBase).href;
      if (!(await cache.match(url))) {
        const r = await fetch(url, { cache: 'no-store', headers: { 'X-Go2-Save': '1' }, signal });
        if (!r.ok) throw new Error(`${rel} を取り寄せられません（${r.status}）`);
        const buf = await r.arrayBuffer();
        if (buf.byteLength !== bytes) throw new Error(`${rel} の大きさが違います（${buf.byteLength} / ${bytes}）`);
        const type = r.headers.get('Content-Type') ?? 'application/octet-stream';
        await cache.put(url, new Response(buf, { status: 200, headers: { 'Content-Type': type, 'Content-Length': String(bytes) } }));
      }
      done += bytes;
      files++;
      report();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const saved: SavedData = { version: cur.version, label: cur.label, bytes: cur.bytes, at: new Date().toISOString() };
  localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
  return saved;
}

/** 保存したデータを消す。 */
export async function deleteSaved(): Promise<void> {
  const s = readSaved();
  localStorage.removeItem(SAVED_KEY);
  if (s && 'caches' in window) await caches.delete(DATA_CACHE_PREFIX + s.version);
}

export async function storageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    const e = await navigator.storage?.estimate?.();
    return e && e.usage != null && e.quota != null ? { usage: e.usage, quota: e.quota } : null;
  } catch {
    return null;
  }
}
