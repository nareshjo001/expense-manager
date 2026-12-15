import { format, isValid, parseISO } from "date-fns";

// Keep a date-only receipt value on its original calendar day.
export function expenseCalendarDay(value) {
  if (!value) return "";
  const date = typeof value === "string" ? parseISO(value) : value;
  return isValid(date) ? format(date, "yyyy-MM-dd") : "";
}
