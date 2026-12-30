'use client';

import { useEffect, useMemo, useState } from 'react';
import { getDevDateOverride } from '../lib/dev/dateOverrideClient';
import { watchTime } from '../lib/watchTime';
import { parisWallClockToDate, toIsoDateString, toParisLocalDate } from '../lib/parisTime';

function getMonday(d: Date): Date {
  const date = new Date(d);
  const day = date.getDay();
  const diff = date.getDate() - day + (day === 0 ? -6 : 1);
  date.setDate(diff);
  date.setHours(0, 0, 0, 0);
  return date;
}

/** Date / bornes de semaine utilisées par l'accueil, le planning et les missions. */
export function useAppDate() {
  const [dayMs, setDayMs] = useState(() => toParisLocalDate(getDevDateOverride() ?? new Date()).getTime());
  useEffect(() => {
    const tomorrow = new Date(dayMs);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const midnight = parisWallClockToDate(toIsoDateString(tomorrow), { hour: 0, minute: 0 });
    return watchTime(midnight?.getTime() ?? null, () => {
      setDayMs(toParisLocalDate(getDevDateOverride() ?? new Date()).getTime());
    });
  }, [dayMs]);

  return useMemo(() => {
    const today = new Date(dayMs);
    const weekStart = getMonday(today);

    const nextWeekStart = new Date(weekStart);
    nextWeekStart.setDate(weekStart.getDate() + 7);

    const nextWeekEnd = new Date(nextWeekStart);
    nextWeekEnd.setDate(nextWeekStart.getDate() + 6);

    return {
      today,
      weekYear: today.getFullYear(),
      weekMonth: today.getMonth() + 1,
      weekStart,
      nextWeekStart,
      nextWeekEnd,
    };
  }, [dayMs]);
}
