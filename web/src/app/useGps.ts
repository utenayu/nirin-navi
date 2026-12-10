// 端末の GPS を見続ける。進行方向は止まっている間は前の値を保つ。
import { useCallback, useEffect, useRef, useState } from 'react';

export interface Fix {
  lon: number;
  lat: number;
  accuracy: number; // m
  speedKmh: number | null;
  heading: number | null; // 度（北が 0、時計回り）。止まっている間は最後の値
  time: number;
}

export type GpsState =
  | { kind: 'off' }
  | { kind: 'waiting' }
  | { kind: 'ok'; fix: Fix }
  | { kind: 'denied' }
  | { kind: 'error'; message: string; last?: Fix };

// この速さより遅いときは、端末の向きの値（ぶれる）を進行方向に使わない。
const MOVING_MPS = 1.5;

// 模擬走行の 1 点（室内での確かめ用。?sim=1）
export interface SimPoint {
  lon: number;
  lat: number;
  heading: number | null;
  speedKmh: number | null;
}

export function useGps(): { state: GpsState; start: () => void; startSim: (path: SimPoint[], stepMs?: number) => void } {
  const [state, setState] = useState<GpsState>({ kind: 'off' });
  const watchId = useRef<number | null>(null);
  const lastHeading = useRef<number | null>(null);
  const lastFix = useRef<Fix | undefined>(undefined);
  const simTimer = useRef<number | null>(null);

  const startSim = useCallback((path: SimPoint[], stepMs = 1000) => {
    if (simTimer.current !== null || watchId.current !== null || path.length === 0) return;
    let i = 0;
    const tick = () => {
      const p = path[Math.min(i, path.length - 1)];
      i = i + 1 >= path.length + 3 ? 0 : i + 1; // 終点で 3 回止まってから最初に戻る
      const fix: Fix = { lon: p.lon, lat: p.lat, accuracy: 5, speedKmh: p.speedKmh, heading: p.heading, time: Date.now() };
      lastFix.current = fix;
      setState({ kind: 'ok', fix });
    };
    tick();
    simTimer.current = window.setInterval(tick, stepMs);
  }, []);

  const start = useCallback(() => {
    if (watchId.current !== null) return;
    if (!('geolocation' in navigator)) {
      setState({ kind: 'error', message: 'この端末では位置を取れません' });
      return;
    }
    setState({ kind: 'waiting' });
    watchId.current = navigator.geolocation.watchPosition(
      (p) => {
        const c = p.coords;
        const speed = c.speed !== null && Number.isFinite(c.speed) ? c.speed : null;
        if (c.heading !== null && Number.isFinite(c.heading) && (speed === null || speed >= MOVING_MPS)) {
          lastHeading.current = c.heading;
        }
        const fix: Fix = {
          lon: c.longitude,
          lat: c.latitude,
          accuracy: c.accuracy,
          speedKmh: speed === null ? null : speed * 3.6,
          heading: lastHeading.current,
          time: p.timestamp,
        };
        lastFix.current = fix;
        setState({ kind: 'ok', fix });
      },
      (e) => {
        if (e.code === e.PERMISSION_DENIED) {
          setState({ kind: 'denied' });
          if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
          watchId.current = null;
          return;
        }
        const message = e.code === e.TIMEOUT ? 'GPS の受信を待っています' : 'GPS の位置が取れません';
        setState({ kind: 'error', message, last: lastFix.current });
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 },
    );
  }, []);

  useEffect(
    () => () => {
      if (watchId.current !== null) navigator.geolocation.clearWatch(watchId.current);
      if (simTimer.current !== null) clearInterval(simTimer.current);
    },
    [],
  );

  return { state, start, startSim };
}
