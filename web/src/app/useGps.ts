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

export function useGps(): { state: GpsState; start: () => void } {
  const [state, setState] = useState<GpsState>({ kind: 'off' });
  const watchId = useRef<number | null>(null);
  const lastHeading = useRef<number | null>(null);
  const lastFix = useRef<Fix | undefined>(undefined);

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
    },
    [],
  );

  return { state, start };
}
