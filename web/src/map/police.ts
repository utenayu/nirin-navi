// 取締りの対象エリアを地図に描く（data/police/police.json）。
//   速度取締指針の重点路線: 橙の破線。線の無い重点エリア（市道・学区など）は描かない（市全体を塗ると地図が見にくい）。
//   可搬式オービスの今日の実施予定: 路線があれば赤の破線、無ければ市区町村を薄い赤で塗って縁を赤の破線にする。
import type { Map as MlMap } from 'maplibre-gl';
import type { PoliceJson } from '../alerts/police.ts';

export const POLICE_SOURCE = 'go2-police';
export const POLICE_LAYERS = ['go2-police-area-fill', 'go2-police-area-line', 'go2-police-line'];

type Feature = {
  type: 'Feature';
  properties: { t: string };
  geometry: { type: 'LineString'; coordinates: [number, number][] } | { type: 'Polygon'; coordinates: [number, number][][] };
};
export interface PoliceCollection {
  type: 'FeatureCollection';
  features: Feature[];
}

const pts = (a: number[]): [number, number][] => {
  const out: [number, number][] = [];
  for (let k = 0; k + 1 < a.length; k += 2) out.push([a[k] / 1e5, a[k + 1] / 1e5]);
  return out;
};

/** 地図に描く形（可搬式は today の分だけ） */
export function policeToGeoJSON(d: PoliceJson, today: string): PoliceCollection {
  const features: Feature[] = [];
  const areasDone = new Set<number>();
  for (const it of d.items) {
    if (it.t === '可搬' && it.date !== today) continue;
    for (const l of it.lines ?? []) {
      features.push({ type: 'Feature', properties: { t: it.t }, geometry: { type: 'LineString', coordinates: pts(l) } });
    }
    if (it.t === '可搬' && !it.lines) {
      for (const ai of it.areas ?? []) {
        if (areasDone.has(ai)) continue;
        areasDone.add(ai);
        for (const r of d.areas[ai].rings) {
          features.push({ type: 'Feature', properties: { t: it.t }, geometry: { type: 'Polygon', coordinates: [pts(r)] } });
        }
      }
    }
  }
  return { type: 'FeatureCollection', features };
}

export function addPoliceLayers(map: MlMap, data: PoliceCollection, visible: boolean): void {
  const vis = visible ? 'visible' : 'none';
  if (!map.getSource(POLICE_SOURCE)) map.addSource(POLICE_SOURCE, { type: 'geojson', data });
  // 経路の線より下に置く（経路を隠さない）
  const before = ['route-alt-casing', 'route-casing'].find((id) => map.getLayer(id));
  if (!map.getLayer(POLICE_LAYERS[0])) {
    map.addLayer(
      {
        id: POLICE_LAYERS[0],
        type: 'fill',
        source: POLICE_SOURCE,
        filter: ['==', ['geometry-type'], 'Polygon'],
        layout: { visibility: vis },
        paint: { 'fill-color': '#d0021b', 'fill-opacity': 0.07 },
      },
      before,
    );
    map.addLayer(
      {
        id: POLICE_LAYERS[1],
        type: 'line',
        source: POLICE_SOURCE,
        filter: ['==', ['geometry-type'], 'Polygon'],
        layout: { visibility: vis },
        paint: { 'line-color': '#d0021b', 'line-width': 2, 'line-dasharray': [3, 2], 'line-opacity': 0.7 },
      },
      before,
    );
    map.addLayer(
      {
        id: POLICE_LAYERS[2],
        type: 'line',
        source: POLICE_SOURCE,
        filter: ['==', ['geometry-type'], 'LineString'],
        minzoom: 9,
        layout: { visibility: vis, 'line-cap': 'butt', 'line-join': 'round' },
        paint: {
          'line-color': ['match', ['get', 't'], '可搬', '#d0021b', '#e8590c'],
          'line-width': ['interpolate', ['linear'], ['zoom'], 9, 2, 14, 6, 17, 9],
          'line-dasharray': [2, 1.2],
          'line-opacity': 0.85,
        },
      },
      before,
    );
  }
}

export function setPoliceData(map: MlMap, data: PoliceCollection): void {
  const src = map.getSource(POLICE_SOURCE) as { setData?: (d: unknown) => void } | undefined;
  src?.setData?.(data);
}

export function setPoliceVisible(map: MlMap, visible: boolean): void {
  for (const id of POLICE_LAYERS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible ? 'visible' : 'none');
}
