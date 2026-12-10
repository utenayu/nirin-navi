// コンビニ・ガソリンスタンド・速度取締機・バイク駐車場の印（data/pois/pois.json。pipeline/build_pois.py が OSM から作る）。
// 印の絵は画面の中で描く（コンビニは緑の丸に買い物かご、ガソリンは赤の丸に給油機、速度取締機は橙の丸にカメラ、
// バイク駐車場は紫の丸に P と車輪）。
// 店の名前は拡大したときだけ出す。
import type { Map as MlMap } from 'maplibre-gl';

export interface PoisJson {
  version: string;
  kinds: string[];
  items: [number, number, number, string][]; // [種類, 経度e5, 緯度e5, 表示名]
  cameras?: [number, number][]; // 速度取締機 [経度e5, 緯度e5]（2026-12-11 から。地図では種類 2 として描く）
  parking?: [number, number, string, string][]; // バイク駐車場 [経度e5, 緯度e5, 名前, 説明]（2026-12-11 から。種類 3）
}

/** 地図の上の種類の番号 → 名前（2 は cameras、3 は parking から足す） */
export const POI_KIND_NAME = ['コンビニ', 'ガソリンスタンド', '速度取締機', 'バイク駐車場'];
export const CAMERA_KIND = 2;
export const PARKING_KIND = 3;

/** 印の GeoJSON（点だけ） */
export interface PoiCollection {
  type: 'FeatureCollection';
  features: {
    type: 'Feature';
    id: number;
    properties: { k: number; name: string; icon: string; info: string };
    geometry: { type: 'Point'; coordinates: [number, number] };
  }[];
}

export const POI_SOURCE = 'go2-pois';
export const POI_LAYERS = ['go2-pois-icon'];
const ICON = ['go2-conveni', 'go2-fuel', 'go2-camera', 'go2-moto-parking'];
const COLOR = ['#16843a', '#d3382c', '#e8590c', '#6741d9'];
const PX = 2; // 画素の倍率（Retina で滲まない）
const SIZE = 26; // 印の大きさ（CSS の画素）

/** pois.json を GeoJSON にする（速度取締機は種類 2、バイク駐車場は種類 3 の印として後ろに足す）。 */
export function poisToGeoJSON(d: PoisJson): PoiCollection {
  type Row = [number, number, number, string, string];
  const rows: Row[] = [
    ...d.items.map(([k, x, y, name]): Row => [k, x, y, name, '']),
    ...(d.cameras ?? []).map(([x, y]): Row => [CAMERA_KIND, x, y, '', '']),
    ...(d.parking ?? []).map(([x, y, name, info]): Row => [PARKING_KIND, x, y, name, info]),
  ];
  return {
    type: 'FeatureCollection',
    features: rows.map(([k, x, y, name, info], i) => ({
      type: 'Feature',
      id: i,
      properties: { k, name, icon: ICON[k] ?? ICON[0], info },
      geometry: { type: 'Point', coordinates: [x / 1e5, y / 1e5] },
    })),
  };
}

function drawIcon(kind: number): ImageData {
  const n = SIZE * PX;
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const g = c.getContext('2d')!;
  g.scale(PX, PX);
  const r = SIZE / 2;
  // 丸（白い縁で地図から浮かせる）
  g.beginPath();
  g.arc(r, r, r - 1, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  g.beginPath();
  g.arc(r, r, r - 2.6, 0, Math.PI * 2);
  g.fillStyle = COLOR[kind];
  g.fill();
  g.fillStyle = '#ffffff';
  g.strokeStyle = '#ffffff';
  g.lineJoin = 'round';
  g.lineCap = 'round';
  if (kind === 0) {
    // 買い物かご: 取っ手（弧）と台形
    g.lineWidth = 1.8;
    g.beginPath();
    g.arc(r, 11.5, 4.2, Math.PI, 0);
    g.stroke();
    g.beginPath();
    g.moveTo(6.5, 11.5);
    g.lineTo(19.5, 11.5);
    g.lineTo(17.6, 19);
    g.lineTo(8.4, 19);
    g.closePath();
    g.fill();
  } else if (kind === PARKING_KIND) {
    // バイク駐車場: 太い P と、下に 2 つの車輪
    g.font = 'bold 13px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('P', r, 10.6);
    g.lineWidth = 1.6;
    for (const cx of [8.6, 17.4]) {
      g.beginPath();
      g.arc(cx, 18.2, 2.5, 0, Math.PI * 2);
      g.stroke();
    }
    g.beginPath();
    g.moveTo(8.6, 18.2);
    g.lineTo(13, 15.6);
    g.lineTo(17.4, 18.2);
    g.stroke();
  } else if (kind === CAMERA_KIND) {
    // カメラ: 本体・レンズ・前の箱
    g.fillRect(5.5, 9.5, 12, 8.5);
    g.beginPath();
    g.moveTo(17.5, 11.5);
    g.lineTo(21, 9.5);
    g.lineTo(21, 18);
    g.lineTo(17.5, 16);
    g.closePath();
    g.fill();
    g.fillStyle = COLOR[kind];
    g.beginPath();
    g.arc(11.5, 13.75, 2.6, 0, Math.PI * 2);
    g.fill();
  } else {
    // 給油機: 本体・窓・ホース
    g.fillRect(8, 6.5, 7.5, 13);
    g.fillRect(6.8, 19, 10, 1.6);
    g.fillStyle = COLOR[kind];
    g.fillRect(9.4, 8, 4.7, 3.6);
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(15.5, 10);
    g.lineTo(18.2, 12.2);
    g.lineTo(18.2, 17);
    g.lineTo(19.6, 17);
    g.lineTo(19.6, 11);
    g.stroke();
  }
  return g.getImageData(0, 0, n, n);
}

/** 印の絵・データ・層を地図に足す。visible で出す・出さないを決める。 */
export function addPoiLayers(map: MlMap, data: PoiCollection, visible: boolean): void {
  ICON.forEach((id, k) => {
    if (!map.hasImage(id)) map.addImage(id, drawIcon(k), { pixelRatio: PX });
  });
  if (!map.getSource(POI_SOURCE)) map.addSource(POI_SOURCE, { type: 'geojson', data });
  if (map.getLayer(POI_LAYERS[0])) return;
  map.addLayer({
    id: POI_LAYERS[0],
    type: 'symbol',
    source: POI_SOURCE,
    minzoom: 12.5,
    layout: {
      visibility: visible ? 'visible' : 'none',
      'icon-image': ['get', 'icon'],
      'icon-size': ['interpolate', ['linear'], ['zoom'], 12.5, 0.7, 15, 1],
      'icon-allow-overlap': ['step', ['zoom'], false, 15, true],
      // バイク駐車場 → 速度取締機 → ガソリン → コンビニの順に先に置く（重なったときに残す）
      'symbol-sort-key': ['-', 1, ['get', 'k']],
      'text-field': ['step', ['zoom'], '', 15.5, ['get', 'name']],
      'text-font': ['Noto Sans Medium'],
      'text-size': 11,
      'text-offset': [0, 1.35],
      'text-anchor': 'top',
      'text-optional': true,
      'text-max-width': 8,
    },
    paint: {
      'text-color': '#1d1d1d',
      'text-halo-color': '#ffffff',
      'text-halo-width': 1.6,
    },
  });
}

export function setPoiVisible(map: MlMap, visible: boolean): void {
  for (const id of POI_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
}
