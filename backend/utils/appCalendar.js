"use strict";

const { calendarFormatter, dayStart } = require("./calendarDateRange");
const { resolveTimeZone } = require("./timeZone");

const formatter = calendarFormatter(resolveTimeZone());
const dayLabel = (date = new Date()) => formatter.format(date);
const monthLabel = date => dayLabel(date).slice(0, 7);

function calendarParts(date = new Date()) {
  const [year, month, day] = dayLabel(date).split("-").map(Number);
  return { year, month, day };
}

// Normalize one-based months in UTC before resolving local dates.
function startOfDay(year, month, day = 1) {
  return new Date(dayStart(Date.UTC(year, month - 1, day), formatter));
}

function startOfMonth(date, offset = 0) {
  const { year, month } = calendarParts(date);
  return startOfDay(year, month + offset);
}

function dayOrdinal(date) {
  return Date.parse(dayLabel(date)) / 86400000;
}

function monthOrdinal(date) {
  const { year, month } = calendarParts(date);
  return year * 12 + month - 1;
}

function daysInMonth(date) {
  const { year, month } = calendarParts(date);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

module.exports = {
  calendarParts, dayLabel, dayOrdinal, monthLabel, startOfDay, startOfMonth, monthOrdinal, daysInMonth,
};
