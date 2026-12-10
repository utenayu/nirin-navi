// 画面を消さない（Screen Wake Lock）。画面が裏に回ると外れるので、戻ったら取り直す。
import { useCallback, useEffect, useRef, useState } from 'react';

export type WakeState = 'off' | 'on' | 'unsupported' | 'failed';

export function useWakeLock(): { state: WakeState; enable: () => void } {
  const [state, setState] = useState<WakeState>('off');
  const wanted = useRef(false);
  const sentinel = useRef<WakeLockSentinel | null>(null);

  const acquire = useCallback(async () => {
    if (!('wakeLock' in navigator)) {
      setState('unsupported');
      return;
    }
    try {
      const s = await navigator.wakeLock.request('screen');
      sentinel.current = s;
      setState('on');
      s.addEventListener('release', () => {
        if (sentinel.current === s) sentinel.current = null;
        setState((prev) => (prev === 'on' ? 'off' : prev));
      });
    } catch {
      setState('failed');
    }
  }, []);

  const enable = useCallback(() => {
    wanted.current = true;
    if (!sentinel.current) void acquire();
  }, [acquire]);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible' && wanted.current && !sentinel.current) void acquire();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel.current?.release();
    };
  }, [acquire]);

  return { state, enable };
}
