const { calendarParts } = require("./appCalendar");
const MONTH_ABBREVIATIONS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

const MONTH_KEY_PATTERN = /^([A-Za-z]{3})\s+(\d{4})$/;

function buildMonthKeyFromParts(year, monthIndex1Based) {
  const abbreviation = MONTH_ABBREVIATIONS[monthIndex1Based - 1];
  if (!abbreviation || !Number.isInteger(year)) return null;
  return `${abbreviation} ${year}`;
}

function getMonthKey(date) {
  const { year, month } = calendarParts(date);
  return buildMonthKeyFromParts(year, month);
}

function parseMonthKey(monthKey) {
  if (typeof monthKey !== "string") return null;
  const match = monthKey.trim().match(MONTH_KEY_PATTERN);
  if (!match) return null;

  const monthIndex0Based = MONTH_ABBREVIATIONS.indexOf(match[1]);
  if (monthIndex0Based === -1) return null;

  const year = Number(match[2]);
  if (!Number.isFinite(year)) return null;

  return { year, monthIndex0Based };
}

module.exports = {
  MONTH_ABBREVIATIONS,
  MONTH_KEY_PATTERN,
  buildMonthKeyFromParts,
  getMonthKey,
  parseMonthKey,
};
