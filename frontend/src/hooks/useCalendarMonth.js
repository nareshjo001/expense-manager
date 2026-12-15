import { useEffect, useState } from "react";
import { format } from "date-fns";

// Use the same device calendar as the Analysis header and budget picker.
export const currentMonth = (date = new Date()) => format(date, "yyyy-MM");

const currentDay = (date = new Date()) => format(date, "yyyy-MM-dd");

export function useCalendarMonth(enabled = true) {
  return useCalendarKey(currentMonth, enabled);
}

export function useCalendarDay() {
  return useCalendarKey(currentDay, true);
}

const localMidnight = now => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
const utcDay = (now = new Date()) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
const nextUtcMidnight = now => utcDay(now) + 86400000;

export function useUtcDay(enabled = true) {
  return useCalendarKey(utcDay, enabled, nextUtcMidnight);
}

function useCalendarKey(readKey, enabled, nextMidnight = localMidnight) {
  const [key, setKey] = useState(readKey);

  useEffect(() => {
    if (!enabled) {
      // On reactivation, read the current date before starting a new search.
      setKey(null);
      return;
    }
    let timer;
    const checkCalendar = () => {
      clearTimeout(timer);
      const now = new Date();
      setKey(readKey(now));
      // Recheck daily even for monthly keys, accounting for local daylight saving.
      timer = setTimeout(checkCalendar, nextMidnight(now) - now.getTime());
    };
    const onVisibility = () => {
      if (!document.hidden) checkCalendar();
    };

    checkCalendar();
    window.addEventListener("focus", checkCalendar);
    window.addEventListener("pageshow", checkCalendar);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("focus", checkCalendar);
      window.removeEventListener("pageshow", checkCalendar);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [readKey, enabled, nextMidnight]);

  return key ?? readKey();
}
