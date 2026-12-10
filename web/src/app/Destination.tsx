// 目的地を探す板（住所・名前）と、経路の設定（高速道路・その他の有料道路）。
import { useEffect, useRef, useState } from 'react';
import { AddressIndex, type AddressHit } from '../search/address.ts';
import { NameIndex, type NameHit } from '../search/names.ts';
import type { VehicleClass } from '../route/astar.ts';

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
    addrPromise = AddressIndex.open(new URL('data/address/', base).href);
    addrPromise.catch(() => (addrPromise = null));
  }
  if (!namesPromise) {
    namesPromise = NameIndex.open(new URL('data/names/names.json', base).href);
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
}: {
  base: string;
  near: { lon: number; lat: number } | null;
  onPick: (d: Dest) => void;
  onClear?: () => void; // 目的地を決めてあるときだけ
  onClose: () => void;
}) {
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
      {onClear && (
        <button type="button" className="btn clear-btn" onClick={onClear}>
          目的地を取り消す
        </button>
      )}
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
