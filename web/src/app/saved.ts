// 保存した場所と、保存したルート（経由地つき）。端末の中（localStorage）だけに置き、外へは送らない。
import type { Dest } from './Destination.tsx';

export const PLACES_KEY = 'go2:places';
export const ROUTES_KEY = 'go2:routes';
export const MAX_PLACES = 50;
export const MAX_ROUTES = 30;
export const MAX_VIAS = 5; // 経由地の数の上限（区間ごとに経路を探すので多すぎると遅い）
const SAME_M = 30; // これより近く同じ名前の場所は同じとみなす

export interface SavedRoute {
  name: string;
  vias: Dest[];
  dest: Dest;
  at: number; // 保存した時刻（ミリ秒）
}

function meters(a: Dest, b: Dest): number {
  return Math.hypot((a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180), a.lat - b.lat) * 111195;
}

/** 同じ場所か（30 m 以内で同じ名前） */
export function samePlace(a: Dest, b: Dest): boolean {
  return a.label === b.label && meters(a, b) <= SAME_M;
}

function isDest(v: unknown): v is Dest {
  const d = v as Dest;
  return !!d && typeof d.lon === 'number' && typeof d.lat === 'number' && Number.isFinite(d.lon) && Number.isFinite(d.lat) && typeof d.label === 'string';
}

function isRoute(v: unknown): v is SavedRoute {
  const r = v as SavedRoute;
  return !!r && typeof r.name === 'string' && isDest(r.dest) && Array.isArray(r.vias) && r.vias.every(isDest) && typeof r.at === 'number';
}

function read<T>(store: Storage, key: string, ok: (v: unknown) => v is T): T[] {
  try {
    const v = JSON.parse(store.getItem(key) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter(ok) : [];
  } catch {
    return []; // 壊れた中身は無かったことにする
  }
}

export function loadPlaces(store: Storage = localStorage): Dest[] {
  return read(store, PLACES_KEY, isDest);
}

export function loadRoutes(store: Storage = localStorage): SavedRoute[] {
  return read(store, ROUTES_KEY, isRoute);
}

/** 場所を先頭に足す（同じ場所は前のものを消す）。多すぎたら古いものから消す */
export function addPlace(list: Dest[], d: Dest): Dest[] {
  const p = { lon: d.lon, lat: d.lat, label: d.label };
  return [p, ...list.filter((x) => !samePlace(x, p))].slice(0, MAX_PLACES);
}

export function removePlace(list: Dest[], d: Dest): Dest[] {
  return list.filter((x) => !samePlace(x, d));
}

/** ルートの既定の名前（「名古屋城・熱田神宮 経由 中部国際空港」） */
export function routeName(vias: Dest[], dest: Dest): string {
  return vias.length ? `${vias.map((v) => v.label).join('・')} 経由 ${dest.label}` : dest.label;
}

/** ルートを先頭に足す（同じ名前は前のものを消す）。多すぎたら古いものから消す */
export function addRoute(list: SavedRoute[], r: SavedRoute): SavedRoute[] {
  const name = r.name.trim() || routeName(r.vias, r.dest);
  const item: SavedRoute = { name, vias: r.vias.slice(0, MAX_VIAS).map((v) => ({ ...v })), dest: { ...r.dest }, at: r.at };
  return [item, ...list.filter((x) => x.name !== name)].slice(0, MAX_ROUTES);
}

export function removeRoute(list: SavedRoute[], name: string): SavedRoute[] {
  return list.filter((x) => x.name !== name);
}

/** 書き込む。容量が足りないなどで書けなければ false */
export function store(key: string, value: unknown, s: Storage = localStorage): boolean {
  try {
    s.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

/** 並び（経由地・保存した場所）の i 番目を d だけ動かす（-1 で前へ）。範囲外なら同じ並び */
export function moveVia<T>(vias: T[], i: number, d: number): T[] {
  const j = i + d;
  if (i < 0 || i >= vias.length || j < 0 || j >= vias.length) return vias;
  const out = vias.slice();
  [out[i], out[j]] = [out[j], out[i]];
  return out;
}
