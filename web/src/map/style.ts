// 地図の見た目。Protomaps basemaps の明るい配色を、日本語の名前で使う。
// 字体（ラテン文字）と記号画像は自前で配る（public/basemaps-assets、外部へ取りに行かない）。
// 漢字・かなは MapLibre が端末の字体で描く（localIdeographFontFamily の既定）。
import type { StyleSpecification } from 'maplibre-gl';
import { layers, namedFlavor, type Flavor } from '@protomaps/basemaps';
import type { Manifest } from './lookup.ts';
import { PROTOCOL } from './shards.ts';

export const SOURCE = 'protomaps';

// 日差しの下でも道路が見分けられるよう、明るい配色の道路を濃くする。
// 高速道路（原付は通れない）は橙、幹線は淡い黄。
function flavor(): Flavor {
  const f = namedFlavor('light');
  const minorCasing = '#9a9a9a';
  const majorCasing = '#666666';
  return {
    ...f,
    minor_casing: minorCasing,
    minor_service_casing: minorCasing,
    link_casing: majorCasing,
    major_casing_early: majorCasing,
    major_casing_late: majorCasing,
    highway_casing_early: '#555555',
    highway_casing_late: '#555555',
    bridges_minor_casing: minorCasing,
    bridges_link_casing: majorCasing,
    bridges_major_casing: majorCasing,
    bridges_highway_casing: '#555555',
    major: '#fff3b8',
    bridges_major: '#fff3b8',
    highway: '#ffc266',
    bridges_highway: '#ffc266',
    roads_label_minor: '#333333',
    roads_label_major: '#222222',
  };
}

export function makeStyle(manifest: Manifest, appBase: string): StyleSpecification {
  const assets = new URL('basemaps-assets/', appBase).href;
  return {
    version: 8,
    glyphs: `${assets}fonts/{fontstack}/{range}.pbf`,
    sprite: `${assets}sprites/v4/light`,
    sources: {
      [SOURCE]: {
        type: 'vector',
        tiles: [`${PROTOCOL}://{z}/{x}/{y}`],
        minzoom: 0,
        maxzoom: manifest.max_zoom,
        bounds: manifest.bounds,
        // 出典は画面下の帯で常に出すため、MapLibre の出典表示は使わない。
      },
    },
    layers: layers(SOURCE, flavor(), { lang: 'ja' }),
  };
}
