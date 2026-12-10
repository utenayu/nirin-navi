import { useEffect, useRef, useState } from 'react';
import { Map as MlMap, Marker, setWorkerUrl } from 'maplibre-gl';
// MapLibre 6 の裏方（worker）は別ファイル。組み立て後の置き場所を教える。
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { ShardStore, registerProtocol } from '../map/shards.ts';
import { makeStyle } from '../map/style.ts';
import { AlertStore } from '../alerts/store.ts';
import { evaluate, type Evaluation } from '../alerts/engine.ts';
import { Announcer } from '../alerts/announcer.ts';
import { say, spokenLog, unlockSpeech } from '../alerts/speech.ts';
import { simPathAlongSpeed, simPathToStop } from '../alerts/sim.ts';
import { CLASS_RULES, type VehicleClass } from '../route/astar.ts';
import { RouteService, type LonLat, type Plan } from '../route/service.ts';
import {
  formatDistance, formatDuration, loadPrefs, PrefsPicker, savePrefs, SearchSheet,
  type Dest, type RoutePrefs,
} from './Destination.tsx';
import { AlertSign, ALERT_TEXT, LimitSign } from './Signs.tsx';
import { useGps, type Fix, type GpsState } from './useGps.ts';
import { useWakeLock, type WakeState } from './useWakeLock.ts';

setWorkerUrl(workerUrl);

const APP_BASE = new URL('.', location.href).href;
const TILES_BASE = new URL('data/tiles/', APP_BASE).href;
const ALERTS_BASE = new URL('data/alerts/', APP_BASE).href;
const GRAPH_BASE = new URL('data/graph/', APP_BASE).href;
const EMPTY_FC = { type: 'FeatureCollection' as const, features: [] };
const LONG_PRESS_MS = 600;
const START: [number, number] = [136.8815, 35.1709]; // 名古屋駅
const FOLLOW_ZOOM = 16;
// 模擬走行（室内での確かめ用）: ?sim=1 は一時停止へ近づく、?sim=2 は制限速度の区間を制限より速く走る
const SIM = new URLSearchParams(location.search).get('sim');
const CLASS_KEY = 'nirin-navi:class';
const CLASSES: VehicleClass[] = ['moped', 'small', 'moto'];

type Orient = 'course' | 'north';

declare global {
  interface Window {
    __nv?: {
      map: MlMap;
      store: ShardStore;
      alerts?: AlertStore;
      evaluation?: Evaluation;
      spoken?: string[];
      route?: RouteService;
      plan?: Plan | null;
      dest?: Dest | null;
    };
  }
}

function gpsLabel(s: GpsState): string {
  switch (s.kind) {
    case 'off':
      return 'GPS 停止中';
    case 'waiting':
      return 'GPS を待っています';
    case 'ok':
      return SIM ? '模擬走行中' : `GPS 受信中 ±${Math.round(s.fix.accuracy)}m`;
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

function loadClass(): VehicleClass {
  const v = localStorage.getItem(CLASS_KEY);
  return v === 'moped' || v === 'small' || v === 'moto' ? v : 'moped';
}

function ClassPicker({ value, onPick }: { value: VehicleClass; onPick: (c: VehicleClass) => void }) {
  return (
    <div className="class-picker" role="radiogroup" aria-label="車両の区分">
      {CLASSES.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          className={`btn class-btn${value === c ? ' on' : ''}`}
          onClick={() => onPick(c)}
        >
          {CLASS_RULES[c].label}
        </button>
      ))}
    </div>
  );
}

export function App() {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  // 目標の拡大率。追従の動きがボタンの拡大を途中で打ち消さないように覚えておく。
  const zoomTarget = useRef<number | null>(null);
  const announcer = useRef(new Announcer());
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [alertStore, setAlertStore] = useState<AlertStore | null>(null);
  const [alertError, setAlertError] = useState<string | null>(null);
  const [cellTick, setCellTick] = useState(0);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [started, setStarted] = useState(false);
  const [follow, setFollow] = useState(true);
  const [orient, setOrient] = useState<Orient>('course');
  const [cls, setCls] = useState<VehicleClass>(loadClass);
  const [picking, setPicking] = useState(false);
  const [showCredit, setShowCredit] = useState(false);
  const [searching, setSearching] = useState(false);
  const [dest, setDest] = useState<Dest | null>(null);
  const [prefs, setPrefs] = useState<RoutePrefs>(loadPrefs);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [routeMsg, setRouteMsg] = useState<string | null>(null);
  const routeSvc = useRef<Promise<RouteService> | null>(null);
  const origin = useRef<LonLat | null>(null); // 目的地を決めたときの出発地
  const originFixed = useRef(false); // 出発地が GPS の位置か（false は地図の中心の仮の位置）
  const [originTick, setOriginTick] = useState(0);
  const fixRef = useRef<Fix | undefined>(undefined);
  const destMarker = useRef<Marker | null>(null);
  const longPress = useRef<(ll: LonLat) => void>(() => {});
  const gps = useGps();
  const wake = useWakeLock();
  const fix = fixOf(gps.state);
  fixRef.current = fix;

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
        // 長押しで目的地（指を 10 px 以上動かしたら取り消す）。パソコンは右クリック
        let lpTimer = 0;
        let lpAt = { x: 0, y: 0 };
        const cancelLp = () => window.clearTimeout(lpTimer);
        m.on('touchstart', (ev) => {
          cancelLp();
          if (ev.originalEvent.touches.length !== 1) return;
          lpAt = { x: ev.point.x, y: ev.point.y };
          const ll = { lon: ev.lngLat.lng, lat: ev.lngLat.lat };
          lpTimer = window.setTimeout(() => longPress.current(ll), LONG_PRESS_MS);
        });
        m.on('touchmove', (ev) => {
          if (Math.hypot(ev.point.x - lpAt.x, ev.point.y - lpAt.y) > 10) cancelLp();
        });
        m.on('touchend', cancelLp);
        m.on('touchcancel', cancelLp);
        m.on('zoomstart', cancelLp);
        m.on('contextmenu', (ev) => longPress.current({ lon: ev.lngLat.lng, lat: ev.lngLat.lat }));
        m.once('load', () => {
          // 経路の線（字の下に描く）
          const firstSymbol = m.getStyle().layers.find((l) => l.type === 'symbol')?.id;
          m.addSource('route', { type: 'geojson', data: EMPTY_FC });
          m.addLayer(
            {
              id: 'route-casing', type: 'line', source: 'route',
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 7, 16, 16] },
            },
            firstSymbol,
          );
          m.addLayer(
            {
              id: 'route-line', type: 'line', source: 'route',
              layout: { 'line-join': 'round', 'line-cap': 'round' },
              paint: { 'line-color': '#6a1b9a', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4, 16, 10] },
            },
            firstSymbol,
          );
          setReady(true);
        });
        mapRef.current = m;
        window.__nv = { ...window.__nv, map: m, store, spoken: spokenLog };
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

  // 交通規制の目録を読む（1 回だけ）。
  useEffect(() => {
    AlertStore.open(ALERTS_BASE).then(
      (s) => {
        setAlertStore(s);
        if (window.__nv) window.__nv.alerts = s;
      },
      (err) => setAlertError(err instanceof Error ? err.message : String(err)),
    );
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

  // 交通規制の判定と音声。
  useEffect(() => {
    if (!alertStore || !fix || !started) return;
    const { ready: cells, pending } = alertStore.around(fix.lon, fix.lat);
    if (pending) void pending.then(() => setCellTick((t) => t + 1));
    const ev = evaluate(
      cells,
      alertStore.rules,
      { lon: fix.lon, lat: fix.lat, heading: fix.heading, speedKmh: fix.speedKmh },
      CLASS_RULES[cls].mask,
      new Date(),
    );
    setEvaluation(ev);
    const speeches = announcer.current.update(ev, fix.speedKmh, Date.now());
    for (const s of speeches) say(s.text, s.urgent);
    if (window.__nv) window.__nv.evaluation = ev;
  }, [alertStore, fix, started, cls, cellTick]);

  // 道路網は最初に経路を探すときに読む
  const getRouter = (): Promise<RouteService> => {
    if (!routeSvc.current) {
      routeSvc.current = RouteService.open(GRAPH_BASE);
      routeSvc.current.then(
        (r) => {
          if (window.__nv) window.__nv.route = r;
        },
        () => (routeSvc.current = null),
      );
    }
    return routeSvc.current;
  };

  const chooseDest = (d: Dest) => {
    const map = mapRef.current;
    origin.current = fix ? { lon: fix.lon, lat: fix.lat } : map ? { lon: map.getCenter().lng, lat: map.getCenter().lat } : null;
    originFixed.current = !!fix;
    // 現在地を取り始める（取れたら出発地を差し替えて探し直す）。模擬走行は「始める」まで位置が無い
    if (!fix && !SIM) gps.start();
    setDest(d);
    setSearching(false);
  };

  // 仮の出発地（地図の中心）で探した後に現在地が取れたら、出発地を差し替える
  useEffect(() => {
    if (!fix || !dest || originFixed.current || started) return;
    origin.current = { lon: fix.lon, lat: fix.lat };
    originFixed.current = true;
    setOriginTick((t) => t + 1);
  }, [fix, dest, started]);
  longPress.current = (ll) => chooseDest({ ...ll, label: '地図で選んだ場所' });

  // 目的地の印
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    if (!dest) {
      destMarker.current?.remove();
      destMarker.current = null;
      return;
    }
    if (!destMarker.current) {
      const el = document.createElement('div');
      el.className = 'dest-pin';
      el.setAttribute('aria-label', '目的地');
      destMarker.current = new Marker({ element: el, anchor: 'bottom' });
    }
    destMarker.current.setLngLat([dest.lon, dest.lat]).addTo(map);
  }, [dest, ready]);

  // 経路を探す（目的地・区分・設定が変わったとき）
  useEffect(() => {
    if (window.__nv) window.__nv.dest = dest;
    if (!dest || !ready) {
      setPlan(null);
      setRouteMsg(null);
      return;
    }
    let cancelled = false;
    setRouteMsg('経路を探しています…');
    const opt = { cls, avoidMotorway: !prefs.motorway, avoidToll: !prefs.toll };
    void (async () => {
      try {
        const svc = await getRouter();
        if (cancelled) return;
        // 走行中は今の位置から（区分・設定を走行中に変えたとき）
        const now = fixRef.current;
        const from = started && now ? { lon: now.lon, lat: now.lat } : (origin.current ?? { lon: START[0], lat: START[1] });
        const p = svc.plan(from, dest, opt);
        if (cancelled) return;
        setPlan(p);
        setRouteMsg(p ? null : 'この区分で通れる経路が見つかりません');
        if (p && !svc.hasShape) {
          // 線の形を読んだら描き直す
          void svc.loadShape().then(() => {
            if (!cancelled) setPlan({ ...p, coords: [[p.from.lon, p.from.lat], ...svc.lineOf(p.result), [p.to.lon, p.to.lat]], detailed: true });
          }, () => {});
        }
      } catch (err) {
        if (!cancelled) setRouteMsg(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- started は探し直しのきっかけにしない
  }, [dest, cls, prefs, ready, originTick]);

  // 経路の線を描き、出発前は全体が見えるように寄せる
  const fitted = useRef<Dest | null>(null);
  useEffect(() => {
    if (window.__nv) window.__nv.plan = plan;
    const map = mapRef.current;
    if (!map || !ready) return;
    const src = map.getSource('route') as import('maplibre-gl').GeoJSONSource | undefined;
    src?.setData(
      plan
        ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: plan.coords } }
        : EMPTY_FC,
    );
    if (plan && !started && fitted.current !== dest) {
      fitted.current = dest;
      let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of plan.coords) {
        w = Math.min(w, x);
        e = Math.max(e, x);
        s = Math.min(s, y);
        n = Math.max(n, y);
      }
      setFollow(false);
      // 開始の帯に隠れない所に収める（縦向きは帯が下、横向きは帯が左）
      const mr = map.getContainer().getBoundingClientRect();
      const st = document.querySelector('.start')?.getBoundingClientRect();
      const pad = { top: 50, left: 30, right: 100, bottom: 30 };
      if (st && st.width > 0) {
        if (st.width < mr.width * 0.7) pad.left = Math.max(pad.left, st.right - mr.left + 20);
        else pad.bottom = Math.max(pad.bottom, mr.bottom - st.top + 20);
      }
      // 余白が大きすぎると収められないので、地図の大きさの 8 割までに抑える
      if (pad.left + pad.right > mr.width * 0.8) pad.left = Math.max(10, mr.width * 0.8 - pad.right);
      if (pad.top + pad.bottom > mr.height * 0.8) pad.bottom = Math.max(10, mr.height * 0.8 - pad.top);
      map.fitBounds([[w, s], [e, n]], { padding: pad, duration: 600 });
    }
  }, [plan, ready, started, dest]);

  const changePrefs = (p: RoutePrefs) => {
    setPrefs(p);
    savePrefs(p);
  };

  const begin = async () => {
    setStarted(true);
    setFollow(true);
    unlockSpeech(
      plan && dest
        ? `${CLASS_RULES[cls].label}で、${dest.label}まで案内します。およそ${formatDuration(plan.seconds)}です`
        : `${CLASS_RULES[cls].label}で案内を始めます`,
    );
    wake.enable();
    const map = mapRef.current;
    if (map && map.getZoom() < FOLLOW_ZOOM) {
      zoomTarget.current = FOLLOW_ZOOM;
      map.easeTo({ zoom: FOLLOW_ZOOM, duration: 500 });
    }
    if (SIM && alertStore) {
      // 名古屋駅のまわりの升がそろうのを待ってから道筋を作る
      let a = alertStore.around(START[0], START[1]);
      if (a.pending) {
        await a.pending;
        a = alertStore.around(START[0], START[1]);
      }
      gps.startSim(
        SIM === '2'
          ? simPathAlongSpeed(a.ready, alertStore.rules, CLASS_RULES[cls].mask, START[0], START[1])
          : simPathToStop(a.ready, START[0], START[1]),
      );
    } else {
      gps.start();
    }
  };

  const pickClass = (c: VehicleClass) => {
    setCls(c);
    localStorage.setItem(CLASS_KEY, c);
    setPicking(false);
    if (started) say(`${CLASS_RULES[c].label}に切り替えました`, true);
  };

  const zoomBy = (d: number) => {
    const map = mapRef.current;
    if (!map) return;
    const z = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), Math.round((zoomTarget.current ?? map.getZoom()) + d)));
    zoomTarget.current = z;
    map.easeTo({ zoom: z, duration: 250 });
  };

  const wakeMsg = started && !SIM ? wakeLabel(wake.state) : null;
  const speed = fix?.speedKmh;
  const over = evaluation ? announcer.current.isOver(evaluation, speed ?? null) : false;
  const top = evaluation?.alerts[0];

  return (
    <div className="app">
      <div ref={box} className="map" />

      <div className="status" aria-live="polite" hidden={!started && !loadError && !alertError}>
        <div className="speed-row">
          <div className={`speed${over ? ' over' : ''}`} aria-label="速さ">
            <span className="num">{speed === null || speed === undefined ? '--' : Math.round(speed)}</span>
            <span className="unit">km/h</span>
          </div>
          {started && evaluation?.limitKmh != null && (
            <div className="limit" aria-label={`制限速度 ${evaluation.limitKmh} キロ`}>
              <LimitSign kmh={evaluation.limitKmh} />
            </div>
          )}
        </div>
        <div className={`pill gps-${gps.state.kind}`}>{gpsLabel(gps.state)}</div>
        {started && (
          <button type="button" className="pill pill-btn" onClick={() => setPicking(true)}>
            {CLASS_RULES[cls].label}
          </button>
        )}
        {started && plan && dest && (
          <div className="pill route-pill">
            {dest.label}まで {formatDistance(plan.meters)}
          </div>
        )}
        {wakeMsg && <div className="pill warn">{wakeMsg}</div>}
        {loadError && <div className="pill bad">{loadError}</div>}
        {alertError && <div className="pill bad">{alertError}</div>}
      </div>

      {started && top && (
        <div className={`alert alert-${top.kind}`} role="alert">
          <div className="alert-sign">
            <AlertSign kind={top.kind} />
          </div>
          <div className="alert-text">
            <div className="alert-label">{ALERT_TEXT[top.kind]}</div>
            {top.dist > 0 && <div className="alert-dist">あと {Math.max(5, Math.round(top.dist / 5) * 5)} m</div>}
          </div>
        </div>
      )}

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
          <ClassPicker value={cls} onPick={pickClass} />
          <div className="dest-row">
            <button type="button" className="btn dest-btn" onClick={() => setSearching(true)} disabled={!ready}>
              {dest ? (
                <>
                  <span className="dest-label">{dest.label}</span>
                  <span className="dest-sub">
                    {plan
                      ? `${formatDistance(plan.meters)}・約 ${formatDuration(plan.seconds)}`
                      : (routeMsg ?? '')}
                  </span>
                </>
              ) : (
                '目的地を探す'
              )}
            </button>
            <button type="button" className="btn small-text" onClick={() => setPicking(true)}>
              設定
            </button>
          </div>
          <button type="button" className="btn big accent" onClick={() => void begin()} disabled={!ready}>
            {ready ? (SIM ? '模擬走行を始める' : '走り始める') : '地図を読み込み中…'}
          </button>
        </div>
      )}

      {searching && (
        <SearchSheet
          base={APP_BASE}
          near={fix ? { lon: fix.lon, lat: fix.lat } : mapRef.current ? { lon: mapRef.current.getCenter().lng, lat: mapRef.current.getCenter().lat } : null}
          onPick={chooseDest}
          onClear={
            dest
              ? () => {
                  setDest(null);
                  setSearching(false);
                }
              : undefined
          }
          onClose={() => setSearching(false)}
        />
      )}

      {picking && (
        <div className="sheet" role="dialog" aria-label="設定">
          <p className="sheet-title">車両の区分</p>
          <ClassPicker value={cls} onPick={pickClass} />
          <p className="sheet-title">経路</p>
          <PrefsPicker prefs={prefs} cls={cls} onChange={changePrefs} />
          <button type="button" className="btn big" onClick={() => setPicking(false)}>
            閉じる
          </button>
        </div>
      )}

      {showCredit && (
        <div className="sheet credit-sheet" role="dialog" aria-label="出典">
          <p className="sheet-title">出典</p>
          <ul>
            <li>
              地図・道路: © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>（ODbL）
            </li>
            <li>
              交通規制: 出典：「交通規制情報」（公益財団法人日本道路交通情報センター）（
              <a href="https://www.jartic.or.jp/service/opendata/">https://www.jartic.or.jp/service/opendata/</a>
              ）を加工して作成
              {alertStore && <>（{alertStore.manifest.source.jartic}）</>}
            </li>
            <li>
              住所: 出典：位置参照情報ダウンロードサービス（国土交通省）（
              <a href="https://nlftp.mlit.go.jp/isj/">https://nlftp.mlit.go.jp/isj/</a>
              ）。「位置参照情報ダウンロードサービス」（国土交通省）をもとに加工して作成
            </li>
            <li>
              地図の作成: <a href="https://protomaps.com">Protomaps</a>・Planetiler。字体 Noto Sans（SIL OFL）
            </li>
          </ul>
          <p className="note">交通規制は実際と違うことがあります。必ず実際の標識・標示に従ってください。</p>
          <button type="button" className="btn big" onClick={() => setShowCredit(false)}>
            閉じる
          </button>
        </div>
      )}

      <footer className="credit">
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">
          © OpenStreetMap contributors
        </a>
        <span className="sep">／</span>
        <span>JARTIC加工</span>
        <span className="sep">／</span>
        <button type="button" className="credit-more" onClick={() => setShowCredit(true)}>
          出典
        </button>
      </footer>
    </div>
  );
}
