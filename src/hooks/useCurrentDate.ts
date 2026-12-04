import { useCallback, useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { toISODate } from '@/utils/dates';

export interface CurrentDateSnapshot {
  todayIso: string;
  nowMinuteKey: string;
}

export function getCurrentDateSnapshot(now: Date = new Date()): CurrentDateSnapshot {
  const todayIso = toISODate(now);
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return {
    todayIso,
    nowMinuteKey: `${todayIso} ${hh}:${mm}`,
  };
}

/**
 * Keeps calendar date (`todayIso`) and current minute (`nowMinuteKey`) fresh even
 * when the app stays alive in memory overnight or across screen locks.
 */
export function useCurrentDate(): CurrentDateSnapshot & {
  refreshClock: () => CurrentDateSnapshot;
} {
  const [snapshot, setSnapshot] = useState<CurrentDateSnapshot>(() =>
    getCurrentDateSnapshot()
  );

  const refreshClock = useCallback((): CurrentDateSnapshot => {
    const next = getCurrentDateSnapshot();
    setSnapshot((prev) =>
      prev.todayIso === next.todayIso && prev.nowMinuteKey === next.nowMinuteKey
        ? prev
        : next
    );
    return next;
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active') {
        refreshClock();
      }
    });
    const timer = setInterval(refreshClock, 30 * 1000);
    return () => {
      sub.remove();
      clearInterval(timer);
    };
  }, [refreshClock]);

  return {
    ...snapshot,
    refreshClock,
  };
}
