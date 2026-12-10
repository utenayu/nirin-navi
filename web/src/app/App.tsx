import { useEffect, useRef, useState } from 'react';
import { Map as MlMap, Marker, setWorkerUrl } from 'maplibre-gl';
// MapLibre 6 の裏方（worker）は別ファイル。組み立て後の置き場所を教える。
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { ShardStore, registerProtocol } from '../map/shards.ts';
import { makeStyle } from '../map/style.ts';
import { useGps, type Fix, type GpsState } from './useGps.ts';
import { useWakeLock, type WakeState } from './useWakeLock.ts';

setWorkerUrl(workerUrl);

const APP_BASE = new URL('.', location.href).href;
const TILES_BASE = new URL('data/tiles/', APP_BASE).href;
const START: [number, number] = [136.8815, 35.1709]; // 名古屋駅
const FOLLOW_ZOOM = 16;

type Orient = 'course' | 'north';

declare global {
  interface Window {
    __nv?: { map: MlMap; store: ShardStore };
  }
}

function gpsLabel(s: GpsState): string {
  switch (s.kind) {
    case 'off':
      return 'GPS 停止中';
    case 'waiting':
      return 'GPS を待っています';
    case 'ok':
      return `GPS 受信中 ±${Math.round(s.fix.accuracy)}m`;
    case 'denied':
      return '位置の使用が許可されていません';
    case 'error':
      return s.message;
  }
}

function wakeLabel(s: WakeState): string | null {
  switch (s) {
    case 'on':
      return null;
    case 'off':
      return '画面が消える状態です';
    case 'unsupported':
      return 'この端末は画面を点けたままにできません';
    case 'failed':
      return '画面を点けたままにできませんでした';
  }
}

function fixOf(s: GpsState): Fix | undefined {
  return s.kind === 'ok' ? s.fix : s.kind === 'error' ? s.last : undefined;
}

export function App() {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  // 目標の拡大率。追従の動きがボタンの拡大を途中で打ち消さないように覚えておく。
  const zoomTarget = useRef<number | null>(null);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [started, setStarted] = useState(false);
  const [follow, setFollow] = useState(true);
  const [orient, setOrient] = useState<Orient>('course');
  const gps = useGps();
  const wake = useWakeLock();
  const fix = fixOf(gps.state);

  // 地図を作る（1 回だけ）。
  useEffect(() => {
    let map: MlMap | null = null;
    let cancelled = false;
    (async () => {
      try {
        const store = await ShardStore.open(TILES_BASE);
        if (cancelled || !box.current) return;
        registerProtocol(store);
        const [w, s, e, n] = store.manifest.bounds;
        const m = new MlMap({
          container: box.current,
          style: makeStyle(store.manifest, APP_BASE),
          center: START,
          zoom: 13,
          minZoom: 7,
          maxZoom: 19,
          maxBounds: [w - 0.5, s - 0.5, e + 0.5, n + 0.5],
          attributionControl: false,
          pitchWithRotate: false,
          dragRotate: false,
        });
        map = m;
        m.touchZoomRotate.disableRotation();
        m.on('dragstart', () => setFollow(false));
        m.on('zoomend', (ev) => {
          if (ev.originalEvent) zoomTarget.current = m.getZoom();
        });
        m.on('error', (ev) => console.error('地図の誤り', ev.error));
        m.once('load', () => setReady(true));
        mapRef.current = m;
        window.__nv = { map: m, store };
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
      map?.remove();
      mapRef.current = null;
    };
  }, []);

  // 自分の位置の印と、追従。
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready || !fix) return;
    if (!markerRef.current) {
      const el = document.createElement('div');
      el.className = 'me';
      el.setAttribute('aria-label', '現在地');
      markerRef.current = new Marker({ element: el, rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat([fix.lon, fix.lat])
        .addTo(map);
    }
    const marker: Marker = markerRef.current;
    marker.setLngLat([fix.lon, fix.lat]);
    marker.setRotation(fix.heading ?? 0);
    marker.getElement().classList.toggle('no-heading', fix.heading === null);
    if (!follow) return;
    const courseUp = orient === 'course' && fix.heading !== null;
    const h = map.getContainer().clientHeight;
    map.easeTo({
      center: [fix.lon, fix.lat],
      bearing: courseUp ? fix.heading! : 0,
      zoom: zoomTarget.current ?? Math.max(map.getZoom(), 12),
      // 進行方向が上のときは、自分を画面の下寄りに置いて前方を広く見せる。
      padding: { top: courseUp ? h * 0.35 : 0, bottom: 0, left: 0, right: 0 },
      duration: 800,
      essential: true,
    });
  }, [fix, follow, orient, ready]);

  const begin = () => {
    setStarted(true);
    gps.start();
    wake.enable();
    const map = mapRef.current;
    if (map && map.getZoom() < FOLLOW_ZOOM) {
      zoomTarget.current = FOLLOW_ZOOM;
      map.easeTo({ zoom: FOLLOW_ZOOM, duration: 500 });
    }
  };

  const zoomBy = (d: number) => {
    const map = mapRef.current;
    if (!map) return;
    const z = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), Math.round((zoomTarget.current ?? map.getZoom()) + d)));
    zoomTarget.current = z;
    map.easeTo({ zoom: z, duration: 250 });
  };

  const wakeMsg = started ? wakeLabel(wake.state) : null;
  const speed = fix?.speedKmh;

  return (
    <div className="app">
      <div ref={box} className="map" />

      <div className="status" aria-live="polite">
        <div className="speed" aria-label="速さ">
          <span className="num">{speed === null || speed === undefined ? '--' : Math.round(speed)}</span>
          <span className="unit">km/h</span>
        </div>
        <div className={`pill gps-${gps.state.kind}`}>{gpsLabel(gps.state)}</div>
        {wakeMsg && <div className="pill warn">{wakeMsg}</div>}
        {loadError && <div className="pill bad">{loadError}</div>}
      </div>

      <div className="controls">
        <button type="button" className="btn" aria-label="拡大" onClick={() => zoomBy(1)}>
          ＋
        </button>
        <button type="button" className="btn" aria-label="縮小" onClick={() => zoomBy(-1)}>
          －
        </button>
        <button
          type="button"
          className="btn small-text"
          aria-pressed={orient === 'course'}
          onClick={() => setOrient((o) => (o === 'course' ? 'north' : 'course'))}
        >
          {orient === 'course' ? (
            <>
              進行方向
              <br />
              が上
            </>
          ) : (
            '北が上'
          )}
        </button>
        {started && !follow && (
          <button type="button" className="btn accent small-text" onClick={() => setFollow(true)}>
            現在地へ
          </button>
        )}
      </div>

      {!started && (
        <div className="start">
          <p className="caution">走行中は画面を操作しないでください。案内は目安です。実際の標識と交通規制に従ってください。</p>
          <button type="button" className="btn big accent" onClick={begin} disabled={!ready}>
            {ready ? '走り始める' : '地図を読み込み中…'}
          </button>
        </div>
      )}

      <footer className="credit">
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
          © OpenStreetMap contributors
        </a>
        <span className="sep">／</span>
        <a href="https://protomaps.com" target="_blank" rel="noopener">
          Protomaps
        </a>
      </footer>
    </div>
  );
}
