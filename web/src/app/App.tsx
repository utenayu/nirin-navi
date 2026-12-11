import { useEffect, useRef, useState } from 'react';
import { Map as MlMap, Marker, setWorkerUrl } from 'maplibre-gl';
// MapLibre 6 の裏方（worker）は別ファイル。組み立て後の置き場所を教える。
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import 'maplibre-gl/dist/maplibre-gl.css';
import { ShardStore, registerProtocol } from '../map/shards.ts';
import { makeStyle } from '../map/style.ts';
import { AlertStore } from '../alerts/store.ts';
import { cameraAlerts, evaluate, type Evaluation } from '../alerts/engine.ts';
import { Announcer } from '../alerts/announcer.ts';
import { say, setMuted, spokenLog, unlockSpeech } from '../alerts/speech.ts';
import { compassHeading, onCompass, startCompass } from './compass.ts';
import { simPathAlongOneway, simPathAlongRoute, simPathAlongSpeed, simPathToStop } from '../alerts/sim.ts';
import { CLASS_RULES, turnIndex, type TurnIndex, type VehicleClass } from '../route/astar.ts';
import { addPoiLayers, addSignalLayer, signalsToGeoJSON, CAMERA_KIND, PARKING_KIND, POI_KIND_NAME, poisToGeoJSON, POI_LAYERS, setPoiVisible, type PoisJson } from '../map/pois.ts';
import { cumulative, Guide, laneIndex, maneuvers, twoStepIndex, type GuideState, type LaneIndex, type Maneuver, type TwoStepIndex } from '../route/guide.ts';
import { blockedEdges, segmentBits, type SegmentsJson } from '../route/restrict.ts';
import { RoadMatcher, type Match } from '../alerts/roadmatch.ts';
import { MotorwayIndex, motorwayProfile, type MotorwayJson, routeParts } from '../route/motorway.ts';
import { SignalIndex, signalsAlong, type SignalsJson } from '../route/signals.ts';
import { RouteService, type LonLat, type Plan } from '../route/service.ts';
import { GuidePanel } from './GuidePanel.tsx';
import {
  formatDistance, formatDuration, loadPrefs, PrefsPicker, savePrefs, SearchSheet,
  type Dest, type RoutePrefs,
} from './Destination.tsx';
import {
  addPlace, addRoute, loadPlaces, loadRoutes, MAX_VIAS, moveVia, PLACES_KEY, removePlace, removeRoute, ROUTES_KEY, samePlace, store,
  type SavedRoute,
} from './saved.ts';
import { ShareSheet } from './ShareApp.tsx';
import { AlertSign, ALERT_TEXT, LimitSign } from './Signs.tsx';
import { HighwayBoard } from './HighwayBoard.tsx';
import { highwayBoards, type Board } from '../route/board.ts';
import { useGps, type Fix, type GpsState } from './useGps.ts';
import { useWakeLock, type WakeState } from './useWakeLock.ts';
import {
  checkLatest, deleteSaved, pruneDataCaches, saveAll, storageEstimate,
  type DataChoice, type DataCurrent, type SavedData, type SaveProgress,
} from './dataver.ts';
import { updater } from './updates.ts';
import { jstDate, PoliceAnnouncer, policeBadge, policeBadgeLines, PoliceIndex, pickPolice, type PoliceHit, type PoliceJson } from '../alerts/police.ts';
import { addPoliceLayers, policeToGeoJSON, setPoliceData, setPoliceVisible } from '../map/police.ts';

setWorkerUrl(workerUrl);

const APP_BASE = new URL('.', location.href).href;
const EMPTY_FC = { type: 'FeatureCollection' as const, features: [] };
const LONG_PRESS_MS = 600;
const START: [number, number] = [136.8815, 35.1709]; // 名古屋駅
const ME_MOVING_KMH = 5; // これより速ければ動いている（印の向きは GPS）。止まっていれば端末の方位
const FOLLOW_ZOOM = 16;
const ROUTE_HW_COLOR = '#00873c'; // ルート線の高速・有料道路の部分
const LANDSCAPE = '(orientation: landscape) and (max-height: 500px)'; // app.css の横画面の指定と同じ条件
/**
 * 追従のときの地図の余白（px）。走行中の表示の部品を除いた、地図の見える部分の真ん中（進行方向が上なら下寄り）に自分を置く。
 * 縦画面: 上は上の帯・速さ・警告の下端、下は案内のまとまりの上端。横画面: 左は案内のまとまり・速さの右端、上は上の帯の下端
 */
function mapPadding(box: HTMLElement, courseUp: boolean): { top: number; bottom: number; left: number; right: number } {
  const r = box.getBoundingClientRect();
  const rect = (sel: string) => {
    const el = document.querySelector(`.hud.riding ${sel}`);
    if (!el || el.closest('[hidden]')) return null;
    const b = el.getBoundingClientRect();
    return b.width && b.height ? b : null;
  };
  const pad = { top: 0, bottom: 0, left: 0, right: 0 };
  const bar = rect('.topbar');
  const speed = rect('.speed-row');
  const alert = rect('.alert');
  const stack = rect('.guide-stack');
  const board = rect('.hboard');
  if (window.matchMedia(LANDSCAPE).matches) {
    pad.top = bar ? bar.bottom - r.top : 0;
    pad.left = Math.max(0, ...[stack, speed, board].map((b) => (b ? b.right - r.left : 0)));
  } else {
    pad.top = Math.max(0, ...[bar, speed, alert, board].map((b) => (b ? b.bottom - r.top : 0)));
    pad.bottom = stack ? r.bottom - stack.top : 0;
  }
  // 進行方向が上なら、見える部分の下寄り（上から 7 割）に置いて前方を広く見せる
  const free = r.height - pad.top - pad.bottom;
  if (courseUp && free > 0) pad.top += free * 0.4;
  // 余白が大きすぎると地図が動けないので、見える部分を 80 px は残す
  if (pad.top + pad.bottom > r.height - 80) pad.top = Math.max(0, r.height - 80 - pad.bottom);
  if (pad.left > r.width - 80) pad.left = Math.max(0, r.width - 80);
  return pad;
}
// 模擬走行（室内での確かめ用）: ?sim=1 は一時停止へ近づく、?sim=2 は制限速度の区間を制限より速く走る、
// ?sim=3 は経路に沿って走る（目的地が無ければ名古屋城）。&off=1 で最初の右左折を曲がらずに直進して探し直しを確かめる。
// &free=1 で同じ道筋を案内なしで走る。?sim=4 は近くの一方通行を禁止の向きに走る（逆走の警告を確かめる）。
// &x=2 で 2 倍の速さで進める（1 秒ごとの位置を 0.5 秒ごとに出す）
const PARAMS = new URLSearchParams(location.search);
const SIM = PARAMS.get('sim');
const SIM_OFF = PARAMS.get('off') === '1';
const SIM_FREE = PARAMS.get('free') === '1'; // ?sim=3&free=1: 同じ道筋を案内なしで走る（逆走・進入禁止の誤報を確かめる）
const SIM_X = Math.min(8, Math.max(0.5, Number(PARAMS.get('x')) || 1));
const SIM_DEST = { lon: 136.89925, lat: 35.18405, label: '名古屋城' };
const REROUTE_MS = 8000; // 探し直しの間をこれだけ空ける
const CLASS_KEY = 'nirin-navi:class';
const POLICE_KEY = 'go2:police'; // 取締りの重点路線・可搬式オービスの予定を知らせるか（'0' で知らせない）
const VOICE_KEY = 'go2:voice'; // 音声案内を出すか（'0' で切る。画面のスピーカーのボタン）
const POI_KEY = 'go2:pois'; // コンビニ・ガソリンスタンド・バイク駐車場・速度取締機・信号機の印を出すか（'0' で出さない。走行中の速度取締機の知らせは出す）
const OPEN_ZOOM = 15; // 開いて現在地が取れたときの拡大率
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
      guide?: GuideState | null;
      maneuvers?: Maneuver[];
      twostep?: { sure: number; maybe: number; mismatched: number };
      lanes?: { nodes: number; mismatched: number };
      restrict?: { edges: number } | null;
      road?: Match | null;
      matcherMs?: number;
      matcherBlockMs?: number;
      reroutes?: number;
      alts?: Plan[];
      vias?: number; // 今の経路が通る経由地の数（通り過ぎたものを除く）
      turns?: { rules: number; mismatched: boolean } | null;
      motorway?: { junctions: number; tolls: number; mismatched: boolean };
      pois?: number;
      cameras?: number;
      parking?: number;
      signals?: number;
      police?: number;
      boards?: Board[];
      followOff?: string[]; // 追従を切った理由（確かめ用。経路全体を見せた・地図を動かした）
      policeHits?: string[];
    };
  }
}

/** バイト数を MB（10^6 バイト）で */
/** スピーカーの絵（切っているときは斜線） */
function SpeakerIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 48 48" width="40" height="40" aria-hidden="true">
      <path d="M6 18 H15 L26 9 V39 L15 30 H6 Z" fill="currentColor" />
      {on ? (
        <g fill="none" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
          <path d="M32 18 Q36 24 32 30" />
          <path d="M37 12 Q45 24 37 36" />
        </g>
      ) : (
        <path d="M32 16 L44 32 M44 16 L32 32" stroke="currentColor" strokeWidth="4.5" strokeLinecap="round" />
      )}
    </svg>
  );
}

function mb(bytes: number): string {
  return (bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0) + ' MB';
}

/** 保存の進み（%） */
function pct(p: SaveProgress): number {
  return Math.round((p.done / Math.max(1, p.total)) * 100);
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

/**
 * 経路ごとに所要時間の字を置く点。ほかの経路からいちばん離れた点を選ぶ（重なった所に置くとどれの字か分からない）。
 * 各経路を 40 点ほどに間引いて比べる。
 */
function labelSpots(routes: [number, number][][]): [number, number][] {
  const sample = (c: [number, number][]) => {
    const step = Math.max(1, Math.floor(c.length / 40));
    const out: [number, number][] = [];
    for (let i = step; i < c.length - step; i += step) out.push(c[i]);
    return out.length ? out : [c[Math.floor(c.length / 2)]];
  };
  const pts = routes.map(sample);
  return pts.map((mine, k) => {
    let best = mine[Math.floor(mine.length / 2)];
    let bestD = -1;
    for (const p of mine) {
      let d = Infinity;
      pts.forEach((other, j) => {
        if (j === k) return;
        for (const q of other) d = Math.min(d, (p[0] - q[0]) ** 2 * 0.67 + (p[1] - q[1]) ** 2);
      });
      if (d > bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  });
}

export function App({ data }: { data: DataChoice }) {
  // データの元（公開先では data/<版>/。dataver.ts が決める）
  const TILES_BASE = new URL('tiles/', data.root).href;
  const ALERTS_BASE = new URL('alerts/', data.root).href;
  const GRAPH_BASE = new URL('graph/', data.root).href;
  const POIS_URL = new URL('pois/pois.json', data.root).href;
  const SIGNALS_URL = new URL('pois/signals.json', data.root).href;
  const POLICE_URL = new URL('police/police.json', data.root).href;
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MlMap | null>(null);
  const markerRef = useRef<Marker | null>(null);
  // 目標の拡大率。追従の動きがボタンの拡大を途中で打ち消さないように覚えておく。
  const zoomTarget = useRef<number | null>(null);
  const announcer = useRef(new Announcer());
  const police = useRef<PoliceIndex | null>(null);
  const policeAnn = useRef(new PoliceAnnouncer());
  const policeDay = useRef('');
  const [policeOn, setPoliceOn] = useState(() => localStorage.getItem(POLICE_KEY) !== '0');
  const policeOnRef = useRef(policeOn);
  policeOnRef.current = policeOn;
  // 音声案内の入り切り（画面のスピーカーのボタン。端末に覚える）
  const [voiceOn, setVoiceOn] = useState(() => localStorage.getItem(VOICE_KEY) !== '0');
  useEffect(() => {
    setMuted(!voiceOn);
  }, [voiceOn]);
  const [policeHits, setPoliceHits] = useState<PoliceHit[]>([]);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [alertStore, setAlertStore] = useState<AlertStore | null>(null);
  const [alertError, setAlertError] = useState<string | null>(null);
  const [cellTick, setCellTick] = useState(0);
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [started, setStarted] = useState(false);
  // 「始める」を押した瞬間に立てる印。押す直前の画面の後始末（経路全体を見せる）が押した後に走って、
  // 縮小したまま追従を切ることがあった（2026-12-11）ので、その処理はこの印も見る
  const startedNow = useRef(false);
  const [follow, setFollow] = useState(true);
  const [orient, setOrient] = useState<Orient>('course');
  const [cls, setCls] = useState<VehicleClass>(loadClass);
  const [picking, setPicking] = useState(false);
  const [showCredit, setShowCredit] = useState(false);
  const [sharing, setSharing] = useState(false); // QR でアプリを教える板
  const [searching, setSearching] = useState(false);
  // 出発前の板（走り始める）を開いているか。閉じると地図だけ見られる（2026-12-11）
  const [startOpen, setStartOpen] = useState(true);
  const [dest, setDest] = useState<Dest | null>(null);
  const [vias, setVias] = useState<Dest[]>([]); // 経由地（この順に通る）
  const [place, setPlace] = useState<Dest | null>(null); // 選んだ地点の札（目的地にする・経由地に足す・保存する）
  const [naming, setNaming] = useState<string | null>(null); // 場所を保存するときの名前（入れている間）
  const [places, setPlaces] = useState<Dest[]>(() => loadPlaces());
  const [routes, setRoutes] = useState<SavedRoute[]>(() => loadRoutes());
  const [listMsg, setListMsg] = useState<string | null>(null); // 保存できなかったときの知らせ
  const viaDone = useRef(0); // 走行中に通り過ぎた経由地の数（探し直しでは残りの経由地だけを通る）
  const viaMarkers = useRef<Marker[]>([]);
  const [prefs, setPrefs] = useState<RoutePrefs>(loadPrefs);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [alts, setAlts] = useState<Plan[]>([]); // 出発前に選べる経路（先頭がいちばん速い）
  const [showPois, setShowPois] = useState(() => localStorage.getItem(POI_KEY) !== '0');
  const [cancelArm, setCancelArm] = useState(false); // 案内の終了をもう一度押して決める間
  const turnsRef = useRef<Promise<TurnIndex | null> | null>(null);
  const motorwayRef = useRef<Promise<MotorwayIndex | null> | null>(null);
  const mwIndex = useRef<MotorwayIndex | null>(null); // 高速・有料道路の案内の表（読めたら）
  const signalsRef = useRef<SignalIndex | null>(null); // 信号機（「2つ目の信号を右」の案内に使う。読めたら）
  const announceGuide = useRef(false); // 走行中に目的地を決めたら、案内の始まりを言う
  const firstFix = useRef(false);
  const [poiPick, setPoiPick] = useState<{ lon: number; lat: number; k: number; name: string; info: string } | null>(null);
  const camerasRef = useRef<[number, number][]>([]); // 速度取締機（走行中に前方を知らせる）
  const showPoisRef = useRef(showPois);
  showPoisRef.current = showPois;
  const pickAlt = useRef<(i: number) => void>(() => {});
  // 段階 4: アプリの新しい版・地図データの保存
  const [, setUpdTick] = useState(0);
  const [ver, setVer] = useState<{ app: string; built: string } | null>(null);
  const [latest, setLatest] = useState<DataCurrent | null>(data.latest);
  const [saved, setSaved] = useState<SavedData | null>(data.saved);
  const [saving, setSaving] = useState<SaveProgress | null>(null);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);
  const [checkMsg, setCheckMsg] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<{ usage: number; quota: number } | null>(null);
  const [dataNoticeOff, setDataNoticeOff] = useState(false);
  const [dataChanged, setDataChanged] = useState(false); // 保存していない人: 開いている間に公開先の版が変わった
  const [routeMsg, setRouteMsg] = useState<string | null>(null);
  const routeSvc = useRef<Promise<RouteService> | null>(null);
  const origin = useRef<LonLat | null>(null); // 目的地を決めたときの出発地
  const originFixed = useRef(false); // 出発地が GPS の位置か（false は地図の中心の仮の位置）
  const [originTick, setOriginTick] = useState(0);
  const fixRef = useRef<Fix | undefined>(undefined);
  const destMarker = useRef<Marker | null>(null);
  const longPress = useRef<(ll: LonLat) => void>(() => {});
  const svcRef = useRef<RouteService | null>(null);
  const twoStep = useRef<Promise<TwoStepIndex | null> | null>(null);
  const lanesP = useRef<Promise<LaneIndex | null> | null>(null);
  const lanesRef = useRef<LaneIndex | null>(null); // 交差点への入り方ごとの車線の印（「右の車線へ」の案内。読めたら）
  const tsRef = useRef<TwoStepIndex | null>(null);
  const guideRef = useRef<Guide | null>(null);
  const [guideState, setGuideState] = useState<GuideState | null>(null);
  const boardsRef = useRef<Board[]>([]); // 経路が通る高速の分かれ道の案内板（経路の順）
  const [rerouting, setRerouting] = useState(false);
  const [rerouteTick, setRerouteTick] = useState(0);
  const lastReroute = useRef(0);
  const onRerouted = useRef<((p: Plan) => void) | null>(null); // 探し直した経路が出たとき（模擬走行の乗り換え）
  const arriving = useRef(false);
  const segments = useRef<Promise<SegmentsJson | null> | null>(null);
  const planRestricted = useRef(false); // 今の経路は JARTIC の一方通行・通行止めを避けて探したか
  const onRoute = useRef(false); // 案内中で、経路の上を走っているか
  // 道路網で今の区間を見分ける（逆走・進入禁止の判定。走り始めたら裏で用意する）
  const matcher = useRef<RoadMatcher | null>(null);
  const matcherStarted = useRef(false);
  const segsRef = useRef<SegmentsJson | null>(null);
  const bitsRef = useRef<{ bits: Uint8Array; cls: VehicleClass; at: number } | null>(null);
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
        // 絵の一覧に無い記号（townhall など）は透明の 1 点で置き換える（毎回の警告を出さない）
        m.setMissingStyleImageResolver((id) => {
          if (!m.hasImage(id)) m.addImage(id, { width: 1, height: 1, data: new Uint8Array(4) });
        });
        m.on('dragstart', (ev) => {
          window.__nv?.followOff?.push(`地図を動かした ${Math.round(performance.now())} ${ev.originalEvent ? ev.originalEvent.type : '操作でない'}`);
          setFollow(false);
        });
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
          // 経路の線（字の下に描く）。選べる別の経路は灰色で、選んだ経路の下に描く
          const firstSymbol = m.getStyle().layers.find((l) => l.type === 'symbol')?.id;
          const round = { 'line-join': 'round', 'line-cap': 'round' } as const;
          m.addSource('route-alt', { type: 'geojson', data: EMPTY_FC });
          m.addLayer(
            {
              id: 'route-alt-casing', type: 'line', source: 'route-alt', layout: round,
              paint: { 'line-color': '#ffffff', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 6, 16, 14] },
            },
            firstSymbol,
          );
          m.addLayer(
            {
              id: 'route-alt-line', type: 'line', source: 'route-alt', layout: round,
              paint: { 'line-color': '#8a90a0', 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 16, 8] },
            },
            firstSymbol,
          );
          // 指で押しやすいように、見えない太い線で押されたかを見る
          m.addLayer(
            { id: 'route-alt-hit', type: 'line', source: 'route-alt', layout: round, paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 28 } },
            firstSymbol,
          );
          m.on('click', 'route-alt-hit', (ev) => {
            const i = ev.features?.[0]?.properties?.i;
            if (typeof i === 'number') pickAlt.current(i);
          });
          m.addSource('route', { type: 'geojson', data: EMPTY_FC });
          m.addSource('route-alt-label', { type: 'geojson', data: EMPTY_FC });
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
              // 高速・有料道路の部分は緑（案内板の緑）、ほかは紫
              paint: { 'line-color': ['case', ['==', ['get', 'hw'], true], ROUTE_HW_COLOR, '#6a1b9a'], 'line-width': ['interpolate', ['linear'], ['zoom'], 10, 4, 16, 10] },
            },
            firstSymbol,
          );
          // 経路ごとの所要時間（線の真ん中に字で出す。いちばん上に描く）
          m.addLayer({
            id: 'route-alt-label', type: 'symbol', source: 'route-alt-label',
            layout: {
              'symbol-placement': 'point',
              'text-field': ['get', 'label'],
              'text-font': ['Noto Sans Medium'],
              'text-size': 14,
              'text-allow-overlap': true,
            },
            paint: {
              'text-color': ['case', ['get', 'sel'], '#6a1b9a', '#3b3f4a'],
              'text-halo-color': '#ffffff',
              'text-halo-width': 2.4,
            },
          });
          // コンビニ・ガソリンスタンド（読めなければ出さない）
          void fetch(POIS_URL)
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`pois.json を取り寄せられません（${r.status}）`))))
            .then((d: PoisJson) => {
              if (!mapRef.current) return;
              addPoiLayers(m, poisToGeoJSON(d), showPoisRef.current);
              camerasRef.current = d.cameras ?? [];
              if (window.__nv) {
                window.__nv.pois = d.items.length;
                window.__nv.cameras = camerasRef.current.length;
                window.__nv.parking = d.parking?.length ?? 0;
              }
            })
            .catch((err) => console.warn('コンビニ・ガソリンスタンド・速度取締機の印を読めません', err));
          // 信号機（読めなければ印も「何個目の信号」の案内も出さない。古いデータの版には無い）
          void fetch(SIGNALS_URL)
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`signals.json を取り寄せられません（${r.status}）`))))
            .then((d: SignalsJson) => {
              if (!mapRef.current) return;
              signalsRef.current = new SignalIndex(d);
              addSignalLayer(m, signalsToGeoJSON(d), showPoisRef.current);
              if (window.__nv) window.__nv.signals = signalsRef.current.size;
            })
            .catch((err) => console.warn('信号機の印を読めません', err));
          // 取締りの重点路線・可搬式オービスの予定（読めなければ出さない。古いデータの版には無い）
          void fetch(POLICE_URL)
            .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`police.json を取り寄せられません（${r.status}）`))))
            .then((d: PoliceJson) => {
              if (!mapRef.current) return;
              police.current = new PoliceIndex(d);
              policeDay.current = jstDate(new Date());
              addPoliceLayers(m, policeToGeoJSON(d, policeDay.current), policeOnRef.current);
              if (window.__nv) window.__nv.police = d.items.length;
            })
            .catch((err) => console.warn('取締りの情報を読めません', err));
          m.on('click', POI_LAYERS[0], (ev) => {
            const f = ev.features?.[0];
            if (!f || f.geometry.type !== 'Point') return;
            const [lon, lat] = f.geometry.coordinates as [number, number];
            setPoiPick({ lon, lat, k: Number(f.properties?.k ?? 0), name: String(f.properties?.name ?? ''), info: String(f.properties?.info ?? '') });
          });
          for (const id of ['route-alt-hit', POI_LAYERS[0]]) {
            m.on('mouseenter', id, () => (m.getCanvas().style.cursor = 'pointer'));
            m.on('mouseleave', id, () => (m.getCanvas().style.cursor = ''));
          }
          setReady(true);
        });
        mapRef.current = m;
        window.__nv = { ...window.__nv, map: m, store, spoken: spokenLog, followOff: [] };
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

  // アプリの版・新しい版の知らせ・地図データの新しい版
  useEffect(() => {
    void fetch(new URL('version.json', APP_BASE))
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => v && setVer(v))
      .catch(() => {});
    const onState = () => setUpdTick((t) => t + 1);
    updater?.addEventListener('state', onState);
    // 保存した版を使っているときは、公開先に新しい版が出ていないかを裏で確かめる
    if (data.saved) void checkLatest(APP_BASE).then((c) => c && setLatest(c));
    // 使っていない版のデータの保存場所を消す
    void pruneDataCaches([data.version, data.saved?.version ?? null]);
    // 画面に戻ったら、公開先の版が変わっていないか確かめる（開いたままだと古い版のファイルを取りに行くため）
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || !data.version) return;
      void checkLatest(APP_BASE).then((c) => {
        if (!c) return;
        setLatest(c);
        if (!data.saved && c.version !== data.version) setDataChanged(true);
      });
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      updater?.removeEventListener('state', onState);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 開いたときに 1 回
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

  // 開いたら現在地を取り始める（模擬走行は「始める」まで位置が無い）
  useEffect(() => {
    if (!SIM) gps.start();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 開いたときに 1 回
  }, []);

  // 最初に位置が取れたら、その場所へ寄せて少し拡大する（目的地を選んだ後は経路の全体を見せるので寄せない）
  useEffect(() => {
    if (!fix || firstFix.current) return;
    firstFix.current = true;
    if (!started && !dest && zoomTarget.current === null) zoomTarget.current = OPEN_ZOOM;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 最初の位置のときだけ
  }, [fix]);

  // 止まっている間は、端末の方位が変わるたびに印だけ回す（画面全体は描き直さない）
  const movingRef = useRef(false);
  useEffect(
    () =>
      onCompass((h) => {
        const m = markerRef.current;
        if (!m || movingRef.current || SIM) return;
        m.setRotation(h);
        m.getElement().classList.remove('no-heading');
      }),
    [],
  );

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
    // 印の向き: 動いている間は GPS の向き、止まっている間・動き出す前は端末の方位（読めれば）
    const moving = fix.speedKmh !== null && fix.speedKmh >= ME_MOVING_KMH;
    movingRef.current = moving;
    const shown = !moving && !SIM && compassHeading() !== null ? compassHeading() : fix.heading;
    marker.setRotation(shown ?? 0);
    marker.getElement().classList.toggle('no-heading', shown === null);
    if (!follow) return;
    const courseUp = orient === 'course' && fix.heading !== null;
    map.easeTo({
      center: [fix.lon, fix.lat],
      bearing: courseUp ? fix.heading! : 0,
      zoom: zoomTarget.current ?? Math.max(map.getZoom(), 12),
      // 進行方向が上のときは、自分を画面の下寄りに置いて前方を広く見せる。
      // 表示の部品（上の帯・速さ・警告・案内のまとまり）を除いた、地図の見える部分に自分を置く
      padding: mapPadding(map.getContainer(), courseUp),
      duration: 800,
      essential: true,
    });
  }, [fix, follow, orient, ready]);

  // 交通規制の判定と音声。
  useEffect(() => {
    if (!alertStore || !fix || !started) return;
    const { ready: cells, pending } = alertStore.around(fix.lon, fix.lat);
    if (pending) void pending.then(() => setCellTick((t) => t + 1));
    // 道路網の見分けが用意できていれば、逆走・進入禁止は区間の規制から決める（規制の表は区分が変わったときと 1 分ごとに作り直す）
    let road: ReturnType<RoadMatcher['alerts']> | null = null;
    let roadSeg: number | null = null; // 照合した区間（取締りの高速・一般道の見分けに使う）
    const rm = matcher.current;
    const segs = segsRef.current;
    if (rm && segs) {
      const nowMs = Date.now();
      if (!bitsRef.current || bitsRef.current.cls !== cls || nowMs - bitsRef.current.at > 60000) {
        bitsRef.current = { bits: segmentBits(segs, CLASS_RULES[cls].mask, new Date()), cls, at: nowMs };
      }
      const m = rm.match(fix.lon, fix.lat, fix.heading, fix.accuracy);
      road = rm.alerts(m, bitsRef.current.bits);
      roadSeg = m ? m.seg : null;
      if (window.__nv) window.__nv.road = m;
    }
    // 今の道が高速か（高架の上下の道の規制・制限速度を取り違えない。分からなければ null）
    const onMw = roadSeg !== null && rm ? rm.isMotorway(roadSeg) : null;
    let ev = evaluate(
      cells,
      alertStore.rules,
      { lon: fix.lon, lat: fix.lat, heading: fix.heading, speedKmh: fix.speedKmh },
      CLASS_RULES[cls].mask,
      new Date(),
      road,
      onMw,
    );
    // 案内中に経路の上を走っているときは、逆走・進入禁止を出さない。経路は同じ規制を避けて探しているので、
    // 出るのは中央分離帯の向こうの車線など、隣の道の線を拾った誤り（2026-12-10 の模擬走行で確認）
    if (onRoute.current && planRestricted.current) {
      ev = { ...ev, alerts: ev.alerts.filter((a) => a.kind !== 'wrongway' && a.kind !== 'noentry') };
    }
    // 前方の速度取締機（いちばん低い順位なので、他の警告が無いときだけ札に出る。音声は 1 か所 1 回）
    const cams = cameraAlerts(camerasRef.current, { lon: fix.lon, lat: fix.lat, heading: fix.heading, speedKmh: fix.speedKmh });
    if (cams.length) ev = { ...ev, alerts: [...ev.alerts, ...cams] };
    setEvaluation(ev);
    const speeches = announcer.current.update(ev, fix.speedKmh, Date.now());
    for (const s of speeches) say(s.text, s.urgent);
    // 取締りの重点路線・可搬式オービスの予定: 入ったときに話し、中にいる間はマークを出す
    const pi = police.current;
    if (pi && policeOnRef.current) {
      const nowD = new Date();
      const day = jstDate(nowD);
      if (day !== policeDay.current && mapRef.current) {
        policeDay.current = day; // 日付が変わったら、地図の可搬式の予定を今日の分に
        setPoliceData(mapRef.current, policeToGeoJSON(pi.data, day));
      }
      const hits = pi.hits(fix.lon, fix.lat, nowD, {
        motorway: onMw,
        canMotorway: cls === 'moto',
        heading: fix.heading ?? null,
      });
      // 知らせるのは今走っている道に合う 1 件だけ（札が何枚も出ると地図が見づらい。速度は道路の標識にそろえる）
      const lim = ev.limitKmh ?? null;
      const pick = pickPolice(hits, lim);
      const shown = pick ? [pick] : [];
      setPoliceHits((prev) => (prev.length === shown.length && prev.every((h, i) => h.i === shown[i].i && h.inTime === shown[i].inTime) ? prev : shown));
      for (const t of policeAnn.current.update(shown, Date.now(), lim)) say(t, false);
      if (window.__nv) window.__nv.policeHits = shown.map((h) => policeBadge(h, lim));
    } else setPoliceHits((prev) => (prev.length ? [] : prev));
    if (window.__nv) window.__nv.evaluation = ev;
  }, [alertStore, fix, started, cls, cellTick]);

  // 道路網は最初に経路を探すときに読む
  const getRouter = (): Promise<RouteService> => {
    if (!routeSvc.current) {
      routeSvc.current = RouteService.open(GRAPH_BASE);
      routeSvc.current.then(
        (r) => {
          svcRef.current = r;
          if (window.__nv) window.__nv.route = r;
        },
        () => (routeSvc.current = null),
      );
    }
    return routeSvc.current;
  };

  // 二段階右折の交差点の表（原付一種の経路と案内で使う）。読めなければ無しで進める
  const getTwoStep = (svc: RouteService): Promise<TwoStepIndex | null> => {
    if (!twoStep.current) {
      twoStep.current = fetch(new URL('twostep.json', ALERTS_BASE))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`twostep.json を取り寄せられません（${r.status}）`))))
        .then((d: { nodes: [number, number, number, number[], number[]][] }) => {
          const { index, mismatched } = twoStepIndex(svc.graph, d.nodes);
          tsRef.current = index;
          if (window.__nv) window.__nv.twostep = { sure: index.sure.size, maybe: index.maybe.size, mismatched };
          return index;
        })
        .catch((err) => {
          console.warn('二段階右折の表を読めません', err);
          twoStep.current = null;
          return null;
        });
    }
    return twoStep.current;
  };

  // 交差点への入り方ごとの車線の印（案内の「右の車線へ」）。読めなければ言わない。古いデータの版には無い
  const getLanes = (svc: RouteService): Promise<LaneIndex | null> => {
    if (!lanesP.current) {
      lanesP.current = fetch(new URL('lanes.json', ALERTS_BASE))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`lanes.json を取り寄せられません（${r.status}）`))))
        .then((d: { nodes: [number, number, number, [number, number][]][] }) => {
          const { index, mismatched } = laneIndex(svc.graph, d.nodes);
          lanesRef.current = index;
          if (window.__nv) window.__nv.lanes = { nodes: index.size, mismatched };
          return index;
        })
        .catch((err) => {
          console.warn('車線の表を読めません', err);
          return null;
        });
    }
    return lanesP.current;
  };

  // JARTIC の一方通行・通行止めの区間（経路探索で避ける）。道路網と作った版が違えば区間の番号が合わないので使わない
  const getSegments = (svc: RouteService): Promise<SegmentsJson | null> => {
    if (!segments.current) {
      segments.current = fetch(new URL('segments.json', ALERTS_BASE))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`segments.json を取り寄せられません（${r.status}）`))))
        .then((d: SegmentsJson) => {
          if (d.source?.graph_core_sha256 !== svc.index.files.core.sha256_gz) {
            console.warn('交通規制の区間が道路網と別の版なので、経路探索では使いません');
            return null;
          }
          return d;
        })
        .catch((err) => {
          console.warn('交通規制の区間を読めません', err);
          segments.current = null;
          return null;
        });
    }
    return segments.current;
  };

  // 高速・有料道路の案内の表（道路網と同じ時に作る motorway.json）。道路網と作った版が違えば使わない
  const getMotorway = (svc: RouteService): Promise<MotorwayIndex | null> => {
    if (!motorwayRef.current) {
      motorwayRef.current = fetch(new URL('motorway.json', GRAPH_BASE))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`motorway.json を取り寄せられません（${r.status}）`))))
        .then((d: MotorwayJson) => {
          const ok = d.source?.graph_core_sha256 === svc.index.files.core.sha256_gz;
          if (window.__nv) window.__nv.motorway = { junctions: d.junctions.length, tolls: d.tolls.length, mismatched: !ok };
          if (!ok) {
            console.warn('高速・有料道路の案内の表が道路網と別の版なので使いません');
            return null;
          }
          mwIndex.current = new MotorwayIndex(d);
          return mwIndex.current;
        })
        .catch((err) => {
          console.warn('高速・有料道路の案内の表を読めません（名前なしで案内します）', err);
          return null;
        });
    }
    return motorwayRef.current;
  };

  // OSM の右左折禁止（道路網と同じ時に作る turns.json）。道路網と作った版が違えば使わない
  const getTurns = (svc: RouteService): Promise<TurnIndex | null> => {
    if (!turnsRef.current) {
      turnsRef.current = fetch(new URL('turns.json', GRAPH_BASE))
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`turns.json を取り寄せられません（${r.status}）`))))
        .then((d: { source?: { graph_core_sha256?: string }; turns: [number, number, number, number][] }) => {
          const ok = d.source?.graph_core_sha256 === svc.index.files.core.sha256_gz;
          if (window.__nv) window.__nv.turns = { rules: d.turns.length, mismatched: !ok };
          if (!ok) {
            console.warn('右左折禁止の表が道路網と別の版なので使いません');
            return null;
          }
          return turnIndex(d.turns);
        })
        .catch((err) => {
          console.warn('右左折禁止の表を読めません', err);
          if (window.__nv) window.__nv.turns = null;
          return null;
        });
    }
    return turnsRef.current;
  };

  // 走り始めたら、道路網・線の形・規制の区間を裏で読み、今の区間を見分ける索引を作る（読めなければ線の判定のまま）
  useEffect(() => {
    if (!started || matcherStarted.current) return;
    matcherStarted.current = true;
    void (async () => {
      try {
        const svc = await getRouter();
        const segs = await getSegments(svc);
        if (!segs) return;
        await svc.loadShape();
        const rm = await RoadMatcher.create(svc.graph);
        matcher.current = rm;
        segsRef.current = segs;
        if (window.__nv) {
          window.__nv.matcherMs = Math.round(rm.buildStats.totalMs);
          window.__nv.matcherBlockMs = Math.round(rm.buildStats.maxBlockMs);
        }
      } catch (err) {
        console.warn('道路網の見分けを用意できません（線の判定で続けます）', err);
        matcherStarted.current = false;
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 走り始めたときに 1 回
  }, [started]);

  // 区分を変えたら、前に見分けた区間を忘れる（通れる道が変わる）
  useEffect(() => {
    matcher.current?.reset();
  }, [cls]);

  const chooseDest = (d: Dest) => {
    const map = mapRef.current;
    origin.current = fix ? { lon: fix.lon, lat: fix.lat } : map ? { lon: map.getCenter().lng, lat: map.getCenter().lat } : null;
    originFixed.current = !!fix;
    // 現在地を取り始める（取れたら出発地を差し替えて探し直す）。模擬走行は「始める」まで位置が無い
    if (!fix && !SIM) gps.start();
    if (started) announceGuide.current = true;
    setDest(d);
    setSearching(false);
    setPoiPick(null);
    setStartOpen(false); // 目的地を決めたら板を閉じて地図で経路を見せる（経路の選択と「経路・走り始める」は画面の下。2026-12-11 ユーザー指示）
  };

  // 案内を終える（走行は続け、警告は出し続ける）。1 回目はボタンが「もう一度押すと終了」に変わるだけ
  const cancelTimer = useRef(0);
  const cancelGuide = () => {
    window.clearTimeout(cancelTimer.current);
    if (!cancelArm) {
      setCancelArm(true);
      cancelTimer.current = window.setTimeout(() => setCancelArm(false), 4000);
      return;
    }
    setCancelArm(false);
    setDest(null);
    setVias([]);
    setRerouting(false);
    onRerouted.current = null;
    say('案内を終了しました', true);
  };

  useEffect(() => {
    if (picking) void storageEstimate().then(setEstimate);
  }, [picking]);

  const togglePolice = (on: boolean) => {
    setPoliceOn(on);
    localStorage.setItem(POLICE_KEY, on ? '1' : '0');
    if (mapRef.current) setPoliceVisible(mapRef.current, on);
  };

  const toggleVoice = (on: boolean) => {
    setVoiceOn(on);
    localStorage.setItem(VOICE_KEY, on ? '1' : '0');
    setMuted(!on);
    // iPhone は押した操作の中で話すと、その後も話せる。入れたことを声でも知らせる
    if (on) say('音声案内をオンにします', true);
  };

  const togglePois = (on: boolean) => {
    setShowPois(on);
    localStorage.setItem(POI_KEY, on ? '1' : '0');
    if (mapRef.current) setPoiVisible(mapRef.current, on);
  };

  // 仮の出発地（地図の中心）で探した後に現在地が取れたら、出発地を差し替える
  useEffect(() => {
    if (!fix || !dest || originFixed.current || started) return;
    origin.current = { lon: fix.lon, lat: fix.lat };
    originFixed.current = true;
    setOriginTick((t) => t + 1);
  }, [fix, dest, started]);
  longPress.current = (ll) => openPlace({ ...ll, label: '地図で選んだ場所' });

  // 選んだ地点の札を開く（目的地にする・経由地に足す・保存するを選ぶ）
  function openPlace(d: Dest) {
    getRouter().catch(() => {});
    setPlace(d);
    setNaming(null);
    setListMsg(null);
    setSearching(false);
    setPoiPick(null);
  }
  const addVia = (d: Dest) => {
    if (vias.length >= MAX_VIAS) return;
    if (!dest) {
      // 目的地より先に経由地を選んだ: 出発地はここで決める（目的地を選んだときに決め直す）
      const map = mapRef.current;
      origin.current = fix ? { lon: fix.lon, lat: fix.lat } : map ? { lon: map.getCenter().lng, lat: map.getCenter().lat } : null;
    }
    setVias((v) => [...v, { lon: d.lon, lat: d.lat, label: d.label }]);
    setPlace(null);
    setPoiPick(null);
  };
  const clearRoute = () => {
    setDest(null);
    setVias([]);
  };
  // 保存（端末の中だけ）。書けなければ知らせる
  const keep = <T,>(key: string, list: T[], set: (v: T[]) => void) => {
    set(list);
    setListMsg(store(key, list) ? null : '端末に保存できませんでした（保存できる量が足りない可能性があります）');
  };
  const savePlace = (d: Dest) => keep(PLACES_KEY, addPlace(places, d), setPlaces);
  const unsavePlace = (d: Dest) => keep(PLACES_KEY, removePlace(places, d), setPlaces);
  const saveRoute = (name: string) => {
    if (dest) keep(ROUTES_KEY, addRoute(routes, { name, vias, dest, at: Date.now() }), setRoutes);
  };
  const deleteRoute = (name: string) => keep(ROUTES_KEY, removeRoute(routes, name), setRoutes);
  const loadRoute = (r: SavedRoute) => {
    setVias(r.vias.slice(0, MAX_VIAS));
    chooseDest(r.dest);
  };

  // 経由地の印（番号つき）
  useEffect(() => {
    const map = mapRef.current;
    for (const m of viaMarkers.current) m.remove();
    viaMarkers.current = [];
    if (!map || !ready) return;
    vias.forEach((v, i) => {
      const el = document.createElement('div');
      el.className = 'via-pin';
      el.textContent = String(i + 1);
      el.setAttribute('aria-label', `経由地 ${i + 1}`);
      viaMarkers.current.push(new Marker({ element: el }).setLngLat([v.lon, v.lat]).addTo(map));
    });
  }, [vias, ready]);

  // 経由地・目的地を変えたら、通り過ぎた経由地の数を数え直す（経路を探すより先に動く）
  useEffect(() => {
    viaDone.current = 0;
  }, [vias, dest]);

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
        const [ts, segs, turns] = await Promise.all([
          cls === 'moped' ? getTwoStep(svc) : null,
          getSegments(svc),
          getTurns(svc),
          getMotorway(svc),
          getLanes(svc),
        ]);
        if (cancelled) return;
        // 規制は探すときの時刻と区分で効くものだけ（7〜9 時の一方通行など）
        const blocked = segs ? blockedEdges(svc.graph, segs, CLASS_RULES[cls].mask, new Date()) : null;
        if (window.__nv) window.__nv.restrict = blocked ? { edges: blocked.edges } : null;
        // 走行中は今の位置から（区分・設定を走行中に変えたとき・経路から外れたとき）
        const now = fixRef.current;
        const from = started && now ? { lon: now.lon, lat: now.lat } : (origin.current ?? { lon: START[0], lat: START[1] });
        const fullOpt = { ...opt, twostep: ts?.sure, blocked: blocked?.blocked, turns: turns ?? undefined };
        // 高速の上で外れたときは、高速の節点から探し直す（高架の下の一般道から出ない）
        const onMw = started && !!now && !!guideRef.current?.onMotorway;
        // 経由地は、走行中に通り過ぎたものを除いた残りを順に通る
        const base = Math.min(viaDone.current, vias.length);
        const rest = vias.slice(base);
        const found = svc.planVia(from, rest, dest, fullOpt, started && now ? now.heading : null, onMw);
        const p = found.plan ? { ...found.plan, viaBase: base } : null;
        if (window.__nv) window.__nv.vias = rest.length;
        if (cancelled) return;
        planRestricted.current = !!blocked;
        setPlan(p);
        setAlts(p ? [p] : []);
        setRouteMsg(
          p
            ? null
            : rest.length && found.failed >= 0
              ? found.failed < rest.length
                ? `経由地「${rest[found.failed].label}」へ行ける経路が見つかりません`
                : '最後の経由地から目的地へ行ける経路が見つかりません'
              : 'この区分で通れる経路が見つかりません',
        );
        setRerouting(false);
        const after = onRerouted.current;
        onRerouted.current = null;
        if (p && after) after(p);
        // 別の経路は経由地が無いときだけ（別の経路の探し方は出発と到着の節点だけを見るので、経由地を通らない）
        if (p && !started && !rest.length) {
          // 別の経路は、最初の経路を画面に出してから探す
          await new Promise((r) => window.setTimeout(r, 30));
          if (cancelled) return;
          const more = svc.alternatives(p, fullOpt, 2);
          if (cancelled) return;
          setAlts([p, ...more]);
          if (window.__nv) window.__nv.alts = [p, ...more];
        }
        if (p && !svc.hasShape) {
          // 線の形を読んだら描き直す（選んだ経路も、選べる経路も）
          void svc.loadShape().then(() => {
            if (cancelled) return;
            const detail = (q: Plan): Plan => ({ ...q, ...svc.geometry(q.result, q.from, q.to), detailed: true });
            setAlts((prev) => prev.map(detail));
            setPlan((prev) => (prev ? detail(prev) : prev));
          }, () => {});
        }
      } catch (err) {
        if (!cancelled) {
          setRouteMsg(err instanceof Error ? err.message : String(err));
          setRerouting(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- started は探し直しのきっかけにしない
  }, [dest, vias, cls, prefs, ready, originTick, rerouteTick]);

  // 走行中の案内を作る（経路・区分が変わったとき）。前の案内で話した段は引き継ぐ
  useEffect(() => {
    const svc = svcRef.current;
    if (!plan || !started || !svc) {
      guideRef.current = null;
      onRoute.current = false;
      setGuideState(null);
      return;
    }
    const items = maneuvers(svc.graph, plan, cls, cls === 'moped' ? (tsRef.current ?? undefined) : undefined, mwIndex.current, lanesRef.current);
    const sig = signalsRef.current && plan.detailed ? signalsAlong(plan.coords, cumulative(plan.coords), signalsRef.current) : null;
    const g = new Guide(plan, items, motorwayProfile(svc.graph, plan, CLASS_RULES[cls].mask, mwIndex.current), sig);
    boardsRef.current = mwIndex.current ? highwayBoards(svc.graph, plan, mwIndex.current, CLASS_RULES[cls].mask) : [];
    if (window.__nv) window.__nv.boards = boardsRef.current;
    if (!guideRef.current && announceGuide.current && dest) {
      announceGuide.current = false;
      const through = plan.vias?.length ? `経由地${plan.vias.length}か所を通って、` : '';
      say(`${through}${dest.label}まで案内します。およそ${formatDuration(plan.seconds)}です`, true);
    }
    if (guideRef.current) g.inherit(guideRef.current);
    guideRef.current = g;
    if (window.__nv) window.__nv.maneuvers = items;
  }, [plan, started, cls]);

  // 位置が変わるたびに案内を進める。外れたら探し直し、着いたら目的地を消す
  useEffect(() => {
    const g = guideRef.current;
    if (!g || !fix || !started) return;
    const { state, speeches } = g.update(fix.lon, fix.lat, fix.accuracy, fix.speedKmh);
    setGuideState(state);
    viaDone.current = (g.plan.viaBase ?? 0) + state.viasPassed;
    onRoute.current = !state.offRoute && state.lateral <= Math.max(20, fix.accuracy);
    if (window.__nv) window.__nv.guide = state;
    if (state.offRoute) {
      const now = Date.now();
      if (now - lastReroute.current < REROUTE_MS) return;
      lastReroute.current = now;
      say('経路から外れました。探し直します', true);
      setRerouting(true);
      if (window.__nv) window.__nv.reroutes = (window.__nv.reroutes ?? 0) + 1;
      if (SIM === '3') onRerouted.current = (p) => startRouteSim(p, false);
      setRerouteTick((t) => t + 1);
      return;
    }
    for (const s of speeches) say(s.text, s.urgent);
    if (state.arrived && !arriving.current) {
      arriving.current = true;
      window.setTimeout(() => {
        arriving.current = false;
        setDest(null);
        setVias([]);
      }, 4000);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 位置と経路が変わったときだけ進める
  }, [fix, started, plan]);

  // ?sim=3: 経路に沿って走る。deviate なら最初の右左折（300 m より先）を曲がらずに直進する
  const startRouteSim = (p: Plan, deviate: boolean) => {
    const svc = svcRef.current;
    let at: number | undefined;
    if (deviate && svc) {
      at = maneuvers(svc.graph, p, cls).find((m) => (m.kind === 'right' || m.kind === 'left') && m.at > 300)?.at;
    }
    // 案内なし（free）は、地図の中心から最初の交差点までの道でない直線を走らない
    const coords = SIM_FREE ? p.coords.slice(p.nodeAt[0] ?? 0) : p.coords;
    gps.startSim(simPathAlongRoute(coords, cls === 'moped' ? 30 : 40, at), 1000 / SIM_X, false);
  };

  // ?sim=3 で目的地が無ければ名古屋城にする
  const simDestSet = useRef(false);
  useEffect(() => {
    if (SIM !== '3' || !ready || simDestSet.current) return;
    simDestSet.current = true;
    if (!dest) chooseDest(SIM_DEST);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 最初に 1 回だけ
  }, [ready]);

  // 経路の線を描き、出発前は全体が見えるように寄せる。選べる経路は灰色で、それぞれの所要時間を字で出す
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    if (window.__nv) window.__nv.plan = plan;
    const map = mapRef.current;
    if (!map || !ready) return;
    const src = map.getSource('route') as import('maplibre-gl').GeoJSONSource | undefined;
    src?.setData(
      plan
        ? {
            type: 'FeatureCollection',
            features: (svcRef.current ? routeParts(svcRef.current.graph, plan) : [{ hw: false, coords: plan.coords }]).map((p) => ({
              type: 'Feature' as const,
              properties: { hw: p.hw },
              geometry: { type: 'LineString' as const, coordinates: p.coords },
            })),
          }
        : EMPTY_FC,
    );
    const choosing = !started && !!plan && alts.length > 1;
    const altSrc = map.getSource('route-alt') as import('maplibre-gl').GeoJSONSource | undefined;
    altSrc?.setData({
      type: 'FeatureCollection',
      features: choosing
        ? alts
            .map((a, i) => ({ a, i }))
            .filter(({ a }) => a.result !== plan!.result)
            .map(({ a, i }) => ({ type: 'Feature' as const, properties: { i }, geometry: { type: 'LineString' as const, coordinates: a.coords } }))
        : [],
    });
    const labelSrc = map.getSource('route-alt-label') as import('maplibre-gl').GeoJSONSource | undefined;
    const spots = choosing ? labelSpots(alts.map((a) => a.coords)) : [];
    labelSrc?.setData({
      type: 'FeatureCollection',
      features: spots.map((c, i) => ({
        type: 'Feature' as const,
        properties: { label: formatDuration(alts[i].seconds), sel: alts[i].result === plan!.result },
        geometry: { type: 'Point' as const, coordinates: c },
      })),
    });
    const key = `${dest?.lon},${dest?.lat}/${alts.length}`;
    if (plan && !started && !startedNow.current && fitted.current !== key) {
      fitted.current = key;
      let [w, s, e, n] = [Infinity, Infinity, -Infinity, -Infinity];
      for (const q of alts.length ? alts : [plan]) {
        for (const [x, y] of q.coords) {
          w = Math.min(w, x);
          e = Math.max(e, x);
          s = Math.min(s, y);
          n = Math.max(n, y);
        }
      }
      window.__nv?.followOff?.push(`経路全体を見せた ${Math.round(performance.now())}`);
      setFollow(false);
      // 開始の帯に隠れない所に収める（縦向きは帯が下、横向きは帯が左）
      const mr = map.getContainer().getBoundingClientRect();
      const st = document.querySelector('.start')?.getBoundingClientRect();
      const pad = { top: 50, left: 30, right: 100, bottom: 30 };
      if (st && st.width > 0) {
        if (st.width < mr.width * 0.7) pad.left = Math.max(pad.left, st.right - mr.left + 20);
        else pad.bottom = Math.max(pad.bottom, mr.bottom - st.top + 20);
      }
      // 板を閉じているときは、画面の下の経路の選択の段に隠れない所に収める
      const bar = document.querySelector('.route-bar')?.getBoundingClientRect();
      if (bar && bar.height > 0) pad.bottom = Math.max(pad.bottom, mr.bottom - bar.top + 20);
      // 余白が大きすぎると収められないので、地図の大きさの 8 割までに抑える
      if (pad.left + pad.right > mr.width * 0.8) pad.left = Math.max(10, mr.width * 0.8 - pad.right);
      if (pad.top + pad.bottom > mr.height * 0.8) pad.bottom = Math.max(10, mr.height * 0.8 - pad.top);
      map.fitBounds([[w, s], [e, n]], { padding: pad, duration: 600 });
    }
  }, [plan, alts, ready, started, dest]);

  pickAlt.current = (i: number) => {
    if (!started && alts[i]) setPlan(alts[i]);
  };
  // 経路の選択のボタン（出発前の板の中と、板を閉じたときの画面の下で使う）
  const renderAlts = () =>
    plan && alts.length > 1 ? (
      <div className="alt-list" role="radiogroup" aria-label="経路の選択">
        {alts.map((a, i) => {
          const on = a.result === plan.result;
          const diff = Math.round((a.seconds - alts[0].seconds) / 60);
          return (
            <button key={i} type="button" role="radio" aria-checked={on} className={`alt-btn${on ? ' on' : ''}`} onClick={() => pickAlt.current(i)}>
              <span className="alt-time">{formatDuration(a.seconds)}</span>
              <span className="alt-sub">
                {formatDistance(a.meters)}
                <span className="alt-note">{i === 0 ? '・おすすめ' : diff > 0 ? `・+${diff}分` : ''}</span>
              </span>
            </button>
          );
        })}
      </div>
    ) : null;

  const changePrefs = (p: RoutePrefs) => {
    setPrefs(p);
    savePrefs(p);
  };

  const begin = async () => {
    startCompass();
    startedNow.current = true;
    setStarted(true);
    setFollow(true);
    unlockSpeech(
      plan && dest && !(SIM === '3' && SIM_FREE)
        ? `${CLASS_RULES[cls].label}で、${dest.label}まで案内します。およそ${formatDuration(plan.seconds)}です`
        : `${CLASS_RULES[cls].label}で案内を始めます`,
    );
    wake.enable();
    const map = mapRef.current;
    map?.stop(); // 経路全体を見せる動き（fitBounds）が途中なら止める
    if (map && map.getZoom() < FOLLOW_ZOOM) {
      zoomTarget.current = FOLLOW_ZOOM;
      map.easeTo({ zoom: FOLLOW_ZOOM, duration: 500 });
    }
    if (SIM === '3' && plan) {
      // 線の形を読んでから走る（交差点を直線で結んだ線のままだと、曲がった道で外れたと見てしまう）
      const svc = svcRef.current;
      let p = plan;
      if (svc && !plan.detailed) {
        try {
          await svc.loadShape();
          p = { ...plan, ...svc.geometry(plan.result, plan.from, plan.to), detailed: true };
          setPlan(p);
        } catch {
          // 形が読めなければ直線の線のまま走る
        }
      }
      startRouteSim(p, SIM_OFF);
      if (SIM_FREE) setDest(null);
    } else if (SIM && alertStore) {
      // 名古屋駅のまわりの升がそろうのを待ってから道筋を作る
      let a = alertStore.around(START[0], START[1]);
      if (a.pending) {
        await a.pending;
        a = alertStore.around(START[0], START[1]);
      }
      gps.startSim(
        SIM === '2'
          ? simPathAlongSpeed(a.ready, alertStore.rules, CLASS_RULES[cls].mask, START[0], START[1])
          : SIM === '4'
            ? simPathAlongOneway(a.ready, alertStore.rules, CLASS_RULES[cls].mask, START[0], START[1])
            : simPathToStop(a.ready, START[0], START[1]),
      );
    } else {
      gps.start();
    }
  };

  // 地図データを全部保存する（target は保存する版）。使っている版と違う版を保存したら開き直して切り替える
  const saveCtl = useRef<AbortController | null>(null);
  const startSave = async (target: DataCurrent) => {
    if (saving) return;
    setSaveMsg(null);
    const ctl = new AbortController();
    saveCtl.current = ctl;
    try {
      const s2 = await saveAll(APP_BASE, target, setSaving, ctl.signal);
      setSaved(s2);
      setLatest(target);
      if (s2.version !== data.version) {
        setSaveMsg('保存しました。新しいデータで開き直します…');
        window.setTimeout(() => location.reload(), 1500);
      } else {
        setSaveMsg('保存しました。電波が無い所でも地図・経路・警告が使えます');
        void pruneDataCaches([data.version]);
      }
    } catch (e) {
      setSaveMsg(`保存できませんでした（${e instanceof Error ? e.message : String(e)}）。電波の良い所でもう一度押すと、続きから保存します`);
    } finally {
      setSaving(null);
      saveCtl.current = null;
      void storageEstimate().then(setEstimate);
    }
  };
  const removeSaved = async () => {
    await deleteSaved();
    setSaved(null);
    setSaveMsg('保存したデータを消しました');
    void storageEstimate().then(setEstimate);
  };
  const checkUpdate = async () => {
    setCheckMsg('確かめています…');
    const [r, c] = await Promise.all([updater ? updater.check() : Promise.resolve('error' as const), checkLatest(APP_BASE)]);
    if (c) setLatest(c);
    const dataNew = c && c.version !== (saved?.version ?? data.version);
    setCheckMsg(
      r === 'found'
        ? '新しい版を準備しています。用意できたら「更新する」が出ます'
        : r === 'latest'
          ? `アプリは最新の版です${dataNew ? '。地図データに新しい版があります' : ''}`
          : '確かめられませんでした。電波のある所でもう一度お試しください',
    );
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

  // 高速の分かれ道の案内板: 経路の上にいて、板の出し始め（2 km 手前か、そこへ続く高速に入った所）から 30 m 過ぎるまで
  const board =
    started && guideState && !guideState.offRoute
      ? boardsRef.current.find((b) => guideState.along >= b.from && guideState.along <= b.at + 30)
      : undefined;

  return (
    <div className="app">
      <div ref={box} className="map" />

      {!started && updater?.available && !updater.dismissed && (
        <div className="notice" role="status">
          <span className="notice-text">{updater.error || '新しい版があります'}</span>
          <button type="button" className="notice-btn primary" disabled={updater.applying} onClick={() => void updater?.apply()}>
            {updater.applying ? '更新中…' : '更新する'}
          </button>
          <button type="button" className="notice-btn" onClick={() => updater?.dismiss()}>
            あとで
          </button>
        </div>
      )}
      {!started && dataChanged && !(updater?.available && !updater.dismissed) && (
        <div className="notice" role="status">
          <span className="notice-text">地図データが新しくなりました</span>
          <button type="button" className="notice-btn primary" onClick={() => location.reload()}>
            開き直す
          </button>
        </div>
      )}
      {!started &&
        !(updater?.available && !updater.dismissed) &&
        saved &&
        latest &&
        latest.version !== saved.version &&
        !dataNoticeOff && (
          <div className="notice" role="status">
            <span className="notice-text">地図データの新しい版（{latest.label || latest.version}）があります</span>
            <button type="button" className="notice-btn primary" onClick={() => setPicking(true)}>
              設定で保存
            </button>
            <button type="button" className="notice-btn" onClick={() => setDataNoticeOff(true)}>
              あとで
            </button>
          </div>
        )}

      {/* 走行中の表示の格子（app.css の .hud）。上の帯（小さなお知らせ）・速さ・警告・案内のまとまり（緑の分岐の板と青の案内）を
          別々の区画に置き、重ならないようにする。縦画面と横画面は区画の並びだけ変える（2026-12-11） */}
      <div className={`hud${started ? ' riding' : ''}`}>
        <div className="topbar" aria-live="polite" hidden={!started && !loadError && !alertError && gps.state.kind !== 'denied'}>
          {/* 取締りの札は排気量などの札の上の行に出す */}
          {started &&
            policeOn &&
            policeHits.slice(0, 1).map((h) => (
              <div key={h.i} className={`police-badge${h.item.t === '可搬' ? ' kahan' : ''}${h.inTime ? ' now' : ''}`}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="2" y="7" width="14" height="11" rx="2" fill="currentColor" />
                  <path d="M16 10.5 L22 7 L22 18 L16 14.5 Z" fill="currentColor" />
                </svg>
                <span className="police-text">
                  {policeBadgeLines(h, evaluation?.limitKmh ?? null)
                    .filter(Boolean)
                    .map((t, k) => (
                      <span key={k} className={k ? 'police-sub' : 'police-title'}>
                        {t}
                      </span>
                    ))}
                </span>
              </div>
            ))}
          {started && policeOn && policeHits.length > 0 && <div className="topbar-break" aria-hidden="true" />}
          <div className={`pill gps-${gps.state.kind}`}>{gpsLabel(gps.state)}</div>
          {started && (
            <button type="button" className="pill pill-btn" onClick={() => setPicking(true)}>
              {CLASS_RULES[cls].label}
            </button>
          )}
          {started && dest && (
            <div className="pill route-pill">
              {dest.label}
              {plan && !guideState && <> まで {formatDistance(plan.meters)}</>}
            </div>
          )}
          {started && dest && !plan && routeMsg && <div className="pill warn">{routeMsg}</div>}
          {wakeMsg && <div className="pill warn">{wakeMsg}</div>}
          {loadError && <div className="pill bad">{loadError}</div>}
          {alertError && <div className="pill bad">{alertError}</div>}
        </div>

        {started && (
          <div className="speed-row">
            <div className={`speed${over ? ' over' : ''}`} aria-label="速さ">
              <span className="num">{speed === null || speed === undefined ? '--' : Math.round(speed)}</span>
              <span className="unit">km/h</span>
            </div>
            {evaluation?.limitKmh != null && (
              <div className="limit" aria-label={`制限速度 ${evaluation.limitKmh} キロ`}>
                <LimitSign kmh={evaluation.limitKmh} />
              </div>
            )}
          </div>
        )}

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

        {/* 緑の分岐の板は格子の自分の区画に置く（縦画面は上、横画面は左の列の青の案内の上） */}
        {board && guideState && <HighwayBoard board={board} dist={Math.max(0, board.at - guideState.along)} />}

        {started && ((dest && guideState) || (!dest && !searching)) && (
          <div className="guide-stack">
            {dest && guideState && (
              <GuidePanel state={guideState} rerouting={rerouting} cancelArmed={cancelArm} onCancel={cancelGuide} />
            )}
            {!dest && !searching && (
              <button
                type="button"
                className="btn ride-dest"
                onClick={() => {
                  getRouter().catch(() => {});
                  setSearching(true);
                }}
              >
                目的地を探す
              </button>
            )}
          </div>
        )}
      </div>

      <div className="controls">
        {/* 走行中: スピーカー（音声案内の入り切り）と設定。拡大・縮小と同じ列に固定（横画面は右上の隅に固定） */}
          {started && (
            <div className="top-controls">
              <button
                type="button"
                className="btn"
                aria-pressed={voiceOn}
                aria-label={voiceOn ? '音声案内を切る' : '音声案内を入れる'}
                onClick={() => toggleVoice(!voiceOn)}
              >
                <SpeakerIcon on={voiceOn} />
              </button>
              <button type="button" className="btn small-text" onClick={() => setPicking(true)}>
                設定
              </button>
            </div>
          )}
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
        {!follow && fix && (
          <button
            type="button"
            className="btn accent small-text"
            onClick={() => {
              startCompass();
              setFollow(true);
            }}
          >
            現在地へ
          </button>
        )}
      </div>

      {!started && !startOpen && (
        // 板を閉じている間: 経路の選択のボタン（経路が 2 つ以上のとき）と、板を開くボタンを画面の下に出す（地図を見ながら選べる）
        <div className="route-bar">
          {dest && renderAlts()}
          <button
            type="button"
            className="btn start-open"
            onClick={() => {
              startCompass();
              setStartOpen(true);
            }}
          >
            {dest ? '経路・走り始める' : '目的地・走り始める'}
          </button>
        </div>
      )}
      {!started && startOpen && (
        <div className="start">
          <button type="button" className="start-close" aria-label="閉じて地図だけ見る" onClick={() => setStartOpen(false)}>
            ×
          </button>
          <p className="caution">走行中は画面を操作しないでください。案内は目安です。実際の標識と交通規制に従ってください。</p>
          <ClassPicker value={cls} onPick={pickClass} />
          <div className="dest-row">
            <button
              type="button"
              className="btn dest-btn"
              onClick={() => {
                // 道路網（約 16 MB）を探している間に読み始める
                getRouter().catch(() => {});
                startCompass();
                setSearching(true);
              }}
              disabled={!ready}
            >
              {dest ? (
                <>
                  <span className="dest-label">{dest.label}</span>
                  <span className="dest-sub">
                    {(vias.length ? `経由地 ${vias.length}・` : '') +
                      (plan ? `${formatDistance(plan.meters)}・約 ${formatDuration(plan.seconds)}` : (routeMsg ?? ''))}
                  </span>
                </>
              ) : vias.length ? (
                `目的地を探す（経由地 ${vias.length}）`
              ) : (
                '目的地を探す'
              )}
            </button>
            <button type="button" className="btn small-text" onClick={() => setPicking(true)}>
              設定
            </button>
          </div>
          <div className="go-row">
          {renderAlts()}
          <button type="button" className="btn big accent" onClick={() => void begin()} disabled={!ready || (SIM === '3' && !plan)}>
            {!ready ? '地図を読み込み中…' : SIM === '3' && !plan ? '経路を探しています…' : SIM ? '模擬走行を始める' : '走り始める'}
          </button>
          </div>
        </div>
      )}

      {searching && (
        <SearchSheet
          base={data.root}
          near={fix ? { lon: fix.lon, lat: fix.lat } : mapRef.current ? { lon: mapRef.current.getCenter().lng, lat: mapRef.current.getCenter().lat } : null}
          onPick={openPlace}
          onClear={
            dest || vias.length
              ? () => {
                  clearRoute();
                  setSearching(false);
                }
              : undefined
          }
          onClose={() => setSearching(false)}
          dest={dest}
          vias={vias}
          places={places}
          routes={routes}
          msg={listMsg}
          onRemoveVia={(i) => setVias((v) => v.filter((_, j) => j !== i))}
          onMoveVia={(i, d) => setVias((v) => moveVia(v, i, d))}
          onSaveRoute={saveRoute}
          onLoadRoute={loadRoute}
          onDeleteRoute={deleteRoute}
          onDeletePlace={unsavePlace}
          onMovePlace={(i, d) => keep(PLACES_KEY, moveVia(places, i, d), setPlaces)}
        />
      )}

      {picking && (
        <div className="sheet" role="dialog" aria-label="設定">
          <p className="sheet-title">車両の区分</p>
          <ClassPicker value={cls} onPick={pickClass} />
          <p className="sheet-title">経路</p>
          <PrefsPicker prefs={prefs} cls={cls} onChange={changePrefs} />
          <p className="sheet-title">地図データ（電波が無くても使う）</p>
          <div className="about">
            {saved ? (
              <div>
                保存済み：{saved.label || saved.version}（{mb(saved.bytes)}）
              </div>
            ) : (
              <div>保存していません（見た所だけ一時的に保存されます）</div>
            )}
            {data.label && <div>使っている版：{data.label}</div>}
            {estimate && <div>端末の保存量：{mb(estimate.usage)} 使用中</div>}
            {!saved && !latest && !saving && <div>電波のある所で保存できます</div>}
          </div>
          {saving ? (
            <div className="save-progress" role="progressbar" aria-valuenow={pct(saving)}>
              <div className="bar" style={{ width: pct(saving) + '%' }} />
              <span>
                保存中 {pct(saving)}%（{mb(saving.done)} / {mb(saving.total)}）
              </span>
            </div>
          ) : (
            latest &&
            latest.version !== saved?.version && (
              <button type="button" className="btn toggle" onClick={() => void startSave(latest)}>
                {saved ? '新しい版を保存する' : 'この地域のデータを保存する'}（約 {mb(latest.bytes)}）
              </button>
            )
          )}
          {saving && (
            <button type="button" className="btn toggle" onClick={() => saveCtl.current?.abort()}>
              保存を止める
            </button>
          )}
          {saved && !saving && (
            <button type="button" className="btn toggle" onClick={() => void removeSaved()}>
              保存したデータを消す
            </button>
          )}
          {saveMsg && <p className="about">{saveMsg}</p>}
          <p className="sheet-title">地図</p>
          <button
            type="button"
            className={`btn toggle${showPois ? ' on' : ''}`}
            aria-pressed={showPois}
            onClick={() => togglePois(!showPois)}
          >
            コンビニ・ガソリンスタンド・バイク駐車場・速度取締機・信号機：{showPois ? '表示する' : '表示しない'}
          </button>
          <button
            type="button"
            className={`btn toggle${policeOn ? ' on' : ''}`}
            aria-pressed={policeOn}
            onClick={() => togglePolice(!policeOn)}
          >
            取締りの重点路線・可搬式オービスの予定：{policeOn ? '知らせる' : '知らせない'}
          </button>
          <p className="about">
            愛知県警察が公表した速度取締指針と可搬式オービスの実施予定から作っています。記載の場所・時間帯以外でも取締りは行われます。
          </p>
          <p className="sheet-title">アプリ</p>
          <div className="about">
            Go2（ゴーツー）　版 {ver ? ver.built + '（' + ver.app + '）' : '開発用'}
          </div>
          {updater?.available ? (
            <button type="button" className="btn toggle on" disabled={updater.applying} onClick={() => void updater?.apply()}>
              {updater.applying ? '更新中…' : '新しい版に更新する'}
            </button>
          ) : (
            <button type="button" className="btn toggle" onClick={() => void checkUpdate()}>
              更新を確かめる
            </button>
          )}
          {(updater?.error || checkMsg) && <p className="about">{updater?.error || checkMsg}</p>}
          <button
            type="button"
            className="btn toggle"
            onClick={() => {
              setPicking(false);
              setSharing(true);
            }}
          >
            QRでアプリを教える
          </button>
          <button type="button" className="btn big" onClick={() => setPicking(false)}>
            閉じる
          </button>
        </div>
      )}

      {poiPick && (
        <div className="sheet poi-sheet" role="dialog" aria-label="地図の印">
          <p className="sheet-title">{poiPick.name || POI_KIND_NAME[poiPick.k]}</p>
          <p className="poi-kind">
            {poiPick.k === CAMERA_KIND
              ? '速度取締機（OpenStreetMap の登録。実際の場所と違うことがあります）'
              : poiPick.k === PARKING_KIND
                ? 'バイク駐車場（OpenStreetMap の登録。停められる車種・料金・時間は現地の案内で確かめてください）'
                : POI_KIND_NAME[poiPick.k]}
          </p>
          {poiPick.info && <p className="poi-info">{poiPick.info}</p>}
          <div className="row">
            {poiPick.k !== CAMERA_KIND && (
              <button
                type="button"
                className="btn accent"
                onClick={() => {
                  getRouter().catch(() => {});
                  chooseDest({ lon: poiPick.lon, lat: poiPick.lat, label: poiPick.name || POI_KIND_NAME[poiPick.k] });
                }}
              >
                ここへ行く
              </button>
            )}
            {poiPick.k !== CAMERA_KIND && (dest || vias.length > 0) && (
              <button
                type="button"
                className="btn"
                disabled={vias.length >= MAX_VIAS}
                onClick={() => addVia({ lon: poiPick.lon, lat: poiPick.lat, label: poiPick.name || POI_KIND_NAME[poiPick.k] })}
              >
                経由地に追加
              </button>
            )}
            {poiPick.k !== CAMERA_KIND && (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  const d = { lon: poiPick.lon, lat: poiPick.lat, label: poiPick.name || POI_KIND_NAME[poiPick.k] };
                  openPlace(d);
                  // 保存済みでなければ、名前の入力まで開く
                  if (!places.some((p) => samePlace(p, d))) setNaming(d.label);
                }}
              >
                場所を保存
              </button>
            )}
            <button type="button" className="btn" onClick={() => setPoiPick(null)}>
              閉じる
            </button>
          </div>
        </div>
      )}

      {place && (
        <div className="sheet place-sheet" role="dialog" aria-label="選んだ場所">
          <p className="sheet-title">{place.label}</p>
          <div className="place-actions">
            <button
              type="button"
              className="btn big accent"
              onClick={() => {
                chooseDest(place);
                setPlace(null);
              }}
            >
              {dest ? '目的地をここにする' : 'ここへ行く'}
            </button>
            <button type="button" className="btn" disabled={vias.length >= MAX_VIAS} onClick={() => addVia(place)}>
              {vias.length >= MAX_VIAS ? `経由地は ${MAX_VIAS} か所まで` : `経由地に追加${vias.length ? `（${vias.length + 1} か所目）` : ''}`}
            </button>
            {places.some((p) => samePlace(p, place)) ? (
              <button type="button" className="btn" onClick={() => unsavePlace(place)}>
                保存した場所から消す
              </button>
            ) : naming === null ? (
              <button type="button" className="btn" onClick={() => setNaming(place.label)}>
                場所を保存
              </button>
            ) : (
              <div className="name-row">
                <input className="search-input" value={naming} onChange={(e) => setNaming(e.target.value)} aria-label="場所の名前" />
                <button
                  type="button"
                  className="btn accent"
                  onClick={() => {
                    const d = { ...place, label: naming.trim() || place.label };
                    savePlace(d);
                    setPlace(d);
                    setNaming(null);
                  }}
                >
                  保存する
                </button>
              </div>
            )}
            {listMsg && <p className="note bad-text">{listMsg}</p>}
            <button type="button" className="btn" onClick={() => setPlace(null)}>
              閉じる
            </button>
          </div>
        </div>
      )}

      {sharing && <ShareSheet url={APP_BASE} onClose={() => setSharing(false)} />}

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
              取締りの重点路線・可搬式オービスの予定: 愛知県警察「速度取締指針」（各警察署・高速道路交通警察隊）・「可搬式オービス実施予定」を加工して作成。
              記載の場所・時間帯以外でも取締りは行われます
            </li>
            <li>
              地図の作成: <a href="https://protomaps.com">Protomaps</a>・Planetiler。字体 Noto Sans（SIL OFL）
            </li>
            <li>
              QR コード: qrcode-generator（Copyright (c) 2009 Kazuhiko Arase、MIT ライセンス）。QR コードは株式会社デンソーウェーブの登録商標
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
