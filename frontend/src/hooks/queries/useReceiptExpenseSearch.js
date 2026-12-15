import { useUtcDay } from "../useCalendarMonth";
import { useExpenseSearchQuery } from "./useExpenseSearchQuery";

const DAY_MS = 86400000;
const isoDay = ms => new Date(ms).toISOString().slice(0, 10);

// Explicit receipt dates stay fixed. Only a missing or unreadable date follows the UTC day.
export function useReceiptExpenseSearch(receiptDate, { lookbackDays, limit, enabled }) {
  const timestamp = receiptDate ? new Date(receiptDate).getTime() : NaN;
  const hasDate = Number.isFinite(timestamp);
  const today = useUtcDay(enabled && !hasDate);
  const anchor = hasDate ? timestamp : today;

  return useExpenseSearchQuery(
    isoDay(anchor - lookbackDays * DAY_MS),
    isoDay(anchor + 14 * DAY_MS),
    { limit },
    enabled
  );
}