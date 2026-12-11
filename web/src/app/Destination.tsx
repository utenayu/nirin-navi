// 目的地を探す板（住所・名前）と、経路の設定（高速道路・その他の有料道路）。
import { useEffect, useRef, useState } from 'react';
import { AddressIndex, type AddressHit } from '../search/address.ts';
import { NameIndex, type NameHit } from '../search/names.ts';
import type { VehicleClass } from '../route/astar.ts';
import { routeName, type SavedRoute } from './saved.ts';

export interface Dest {
  lon: number;
  lat: number;
  label: string;
}

export interface RoutePrefs {
  motorway: boolean; // 高速道路・自動車専用道路を使う（126cc 以上だけ）
  toll: boolean; // その他の有料道路を使う
}

const PREFS_KEY = 'nirin-navi:route-prefs';

export function loadPrefs(): RoutePrefs {
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<RoutePrefs>;
    return { motorway: v.motorway !== false, toll: v.toll !== false };
  } catch {
    return { motorway: true, toll: true };
  }
}

export function savePrefs(p: RoutePrefs): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(p));
}

// 索引は最初に板を開いたときに 1 回だけ読む
let addrPromise: Promise<AddressIndex> | null = null;
let namesPromise: Promise<NameIndex> | null = null;
function indexes(base: string): [Promise<AddressIndex>, Promise<NameIndex>] {
  if (!addrPromise) {
    addrPromise = AddressIndex.open(new URL('address/', base).href);
    addrPromise.catch(() => (addrPromise = null));
  }
  if (!namesPromise) {
    namesPromise = NameIndex.open(new URL('names/names.json', base).href);
    namesPromise.catch(() => (namesPromise = null));
  }
  return [addrPromise, namesPromise];
}

function km(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
}

export function SearchSheet({
  base,
  near,
  onPick,
  onClear,
  onClose,
  dest = null,
  vias = [],
  places = [],
  routes = [],
  msg = null,
  onRemoveVia,
  onMoveVia,
  onSaveRoute,
  onLoadRoute,
  onDeleteRoute,
  onDeletePlace,
  onMovePlace,
}: {
  base: string;
  near: { lon: number; lat: number } | null;
  onPick: (d: Dest) => void; // 候補・保存した場所を選んだ（目的地にする・経由地に足すかは次の札で選ぶ）
  onClear?: () => void; // 目的地か経由地を決めてあるときだけ
  onClose: () => void;
  dest?: Dest | null;
  vias?: Dest[];
  places?: Dest[];
  routes?: SavedRoute[];
  msg?: string | null; // 保存できなかったときの知らせ
  onRemoveVia?: (i: number) => void;
  onMoveVia?: (i: number, d: number) => void;
  onSaveRoute?: (name: string) => void;
  onLoadRoute?: (r: SavedRoute) => void;
  onDeleteRoute?: (name: string) => void;
  onDeletePlace?: (d: Dest) => void;
  onMovePlace?: (i: number, d: number) => void; // 保存した場所の並びを入れ替える（-1 で上へ）
}) {
  const [naming, setNaming] = useState<string | null>(null); // ルートの名前を入れている間
  const [q, setQ] = useState('');
  const [addr, setAddr] = useState<AddressIndex | null>(null);
  const [names, setNames] = useState<NameIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [addrHits, setAddrHits] = useState<AddressHit[]>([]);
  const [nameHits, setNameHits] = useState<NameHit[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    const [a, n] = indexes(base);
    a.then(setAddr, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    n.then(setNames, (e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    input.current?.focus();
  }, [base]);

  useEffect(() => {
    const my = ++seq.current;
    const text = q.trim();
    if (!text) {
      setAddrHits([]);
      setNameHits([]);
      return;
    }
    const t = setTimeout(() => {
      if (names) setNameHits(names.search(text, near ?? undefined, 20));
      if (addr) {
        void addr.search(text, 5).then((h) => {
          if (seq.current === my) setAddrHits(h);
        });
      }
    }, 150);
    return () => clearTimeout(t);
  }, [q, addr, names, near]);

  const loading = !addr || !names;
  const none = !loading && q.trim() && addrHits.length === 0 && nameHits.length === 0;
  return (
    <div className="sheet search-sheet" role="dialog" aria-label="目的地を探す">
      <p className="sheet-title">目的地を探す</p>
      {(dest || vias.length > 0) && (
        <div className="route-edit" aria-label="今のルート">
          <ol className="stops">
            {vias.map((v, i) => (
              <li key={`v:${i}:${v.lon}:${v.lat}`} className="stop">
                <span className="stop-mark via">{i + 1}</span>
                <span className="stop-label">{v.label}</span>
                <button type="button" className="mini" aria-label={`経由地 ${i + 1} を前へ`} disabled={i === 0} onClick={() => onMoveVia?.(i, -1)}>
                  ↑
                </button>
                <button type="button" className="mini" aria-label={`経由地 ${i + 1} を後ろへ`} disabled={i === vias.length - 1} onClick={() => onMoveVia?.(i, 1)}>
                  ↓
                </button>
                <button type="button" className="mini" aria-label={`経由地 ${i + 1} を外す`} onClick={() => onRemoveVia?.(i)}>
                  ×
                </button>
              </li>
            ))}
            <li className="stop">
              <span className="stop-mark goal">着</span>
              <span className="stop-label">{dest ? dest.label : '目的地を選んでください'}</span>
            </li>
          </ol>
          {dest && onSaveRoute && naming === null && (
            <button type="button" className="btn" onClick={() => setNaming(routeName(vias, dest))}>
              このルートを保存
            </button>
          )}
          {dest && onSaveRoute && naming !== null && (
            <div className="name-row">
              <input className="search-input" value={naming} onChange={(e) => setNaming(e.target.value)} aria-label="ルートの名前" />
              <button
                type="button"
                className="btn accent"
                onClick={() => {
                  onSaveRoute(naming);
                  setNaming(null);
                }}
              >
                保存する
              </button>
            </div>
          )}
          {onClear && (
            <button type="button" className="btn clear-btn" onClick={onClear}>
              目的地と経由地を取り消す
            </button>
          )}
        </div>
      )}
      {msg && <p className="note bad-text">{msg}</p>}
      <input
        ref={input}
        className="search-input"
        type="search"
        enterKeyHint="search"
        placeholder="住所・施設の名前（例: 名古屋市中区栄3-5、熱田神宮）"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        aria-label="住所・施設の名前"
      />
      {error && <p className="note bad-text">{error}</p>}
      {loading && !error && <p className="note">索引を読み込み中…</p>}
      {none && <p className="note">見つかりません。書き方を変えるか、地図を長押しして選んでください。</p>}
      <ul className="results" aria-label="候補">
        {addrHits.map((h) => (
          <li key={`a:${h.label}:${h.lon}`}>
            <button type="button" className="result" onClick={() => onPick({ lon: h.lon, lat: h.lat, label: h.label })}>
              <span className="r-main">{h.label}</span>
              <span className="r-sub">住所{h.note ? `（${h.note}）` : ''}</span>
            </button>
          </li>
        ))}
        {nameHits.map((h) => (
          <li key={`n:${h.name}:${h.lon}:${h.lat}`}>
            <button type="button" className="result" onClick={() => onPick({ lon: h.lon, lat: h.lat, label: h.name })}>
              <span className="r-main">{h.name}</span>
              <span className="r-sub">
                {h.kind}
                {h.meters !== undefined ? `・${km(h.meters)}` : ''}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {!q.trim() && routes.length > 0 && (
        <>
          <p className="list-title">保存したルート</p>
          <ul className="results saved-list" aria-label="保存したルート">
            {routes.map((r) => (
              <li key={`r:${r.name}`} className="saved-item">
                <button type="button" className="result" onClick={() => onLoadRoute?.(r)}>
                  <span className="r-main">{r.name}</span>
                  <span className="r-sub">{r.vias.length ? `経由地 ${r.vias.length} か所・` : ''}{r.dest.label}</span>
                </button>
                <button type="button" className="mini" aria-label={`ルート「${r.name}」を消す`} onClick={() => onDeleteRoute?.(r.name)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {!q.trim() && places.length > 0 && (
        <>
          <p className="list-title">保存した場所</p>
          <ul className="results saved-list" aria-label="保存した場所">
            {places.map((d, i) => (
              <li key={`p:${d.label}:${d.lon}:${d.lat}`} className="saved-item">
                <button type="button" className="result" onClick={() => onPick(d)}>
                  <span className="r-main">{d.label}</span>
                  <span className="r-sub">
                    保存した場所
                    {near ? `・${km(Math.hypot((d.lon - near.lon) * Math.cos((near.lat * Math.PI) / 180), d.lat - near.lat) * 111195)}` : ''}
                  </span>
                </button>
                <button type="button" className="mini" aria-label={`場所「${d.label}」を上へ`} disabled={i === 0} onClick={() => onMovePlace?.(i, -1)}>
                  ↑
                </button>
                <button type="button" className="mini" aria-label={`場所「${d.label}」を下へ`} disabled={i === places.length - 1} onClick={() => onMovePlace?.(i, 1)}>
                  ↓
                </button>
                <button type="button" className="mini" aria-label={`場所「${d.label}」を消す`} onClick={() => onDeletePlace?.(d)}>
                  ×
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="note">地図を長押しして目的地を選ぶこともできます。</p>
      <button type="button" className="btn big" onClick={onClose}>
        閉じる
      </button>
    </div>
  );
}

export function PrefsPicker({
  prefs,
  cls,
  onChange,
}: {
  prefs: RoutePrefs;
  cls: VehicleClass;
  onChange: (p: RoutePrefs) => void;
}) {
  const motoOnly = cls !== 'moto';
  return (
    <div className="prefs" role="group" aria-label="経路の設定">
      <button
        type="button"
        className={`btn toggle${prefs.motorway && !motoOnly ? ' on' : ''}`}
        aria-pressed={prefs.motorway && !motoOnly}
        disabled={motoOnly}
        onClick={() => onChange({ ...prefs, motorway: !prefs.motorway })}
      >
        高速道路を{prefs.motorway && !motoOnly ? '使う' : '使わない'}
        {motoOnly && <span className="toggle-note">126cc以上だけ</span>}
      </button>
      <button
        type="button"
        className={`btn toggle${prefs.toll ? ' on' : ''}`}
        aria-pressed={prefs.toll}
        onClick={() => onChange({ ...prefs, toll: !prefs.toll })}
      >
        有料道路を{prefs.toll ? '使う' : '使わない'}
        <span className="toggle-note">高速道路以外</span>
      </button>
    </div>
  );
}

export function formatDuration(sec: number): string {
  const m = Math.max(1, Math.round(sec / 60));
  return m < 60 ? `${m} 分` : `${Math.floor(m / 60)} 時間 ${m % 60} 分`;
}

export { km as formatDistance };
