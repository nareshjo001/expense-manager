"use strict";

const { resolveTimeZone } = require("./timeZone");

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

function calendarFormatter(timeZone) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  });
}

// Find the first instant of the local day across offset changes.
function dayStart(utcMidnight, formatter) {
  const target = new Date(utcMidnight).toISOString().slice(0, 10);
  let low = utcMidnight - DAY_MS;
  let high = utcMidnight + DAY_MS;
  while (low < high) {
    const mid = low + Math.floor((high - low) / 2);
    if (formatter.format(mid) < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

function parseDateRange(from, to, timeZone = resolveTimeZone()) {
  const isDay = value => typeof value === "string" && DATE_ONLY.test(value);
  const formatter = isDay(from) || isDay(to) ? calendarFormatter(timeZone) : null;
  function bound(value, end) {
    if (value === undefined || value === null || value === "") return undefined;
    if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) return null;
    const date = new Date(value);
    if (!Number.isFinite(date.getTime())) return null;
    if (!isDay(value)) return date;
    if (date.toISOString().slice(0, 10) !== value) return null;
    const first = dayStart(date.getTime(), formatter);
    if (formatter.format(first) !== value) return null;
    return new Date(end ? dayStart(date.getTime() + DAY_MS, formatter) - 1 : first);
  }
  return {
    dateFrom: bound(from, false),
    dateTo: bound(to, true),
    calendarTimeZone: formatter ? timeZone : undefined,
  };
}

// BSON dates have millisecond precision.
function dateRangeFilter(from, to) {
  const range = {};
  if (from) range.$gte = from;
  if (to) {
    const exclusive = new Date(to.getTime() + 1);
    if (Number.isFinite(exclusive.getTime())) range.$lt = exclusive;
    else range.$lte = to;
  }
  return range;
}

module.exports = { parseDateRange, dateRangeFilter, calendarFormatter, dayStart };
