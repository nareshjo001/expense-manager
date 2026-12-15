"use strict";

const { startOfDay } = require("../../utils/appCalendar");

const { getMonthKey } = require("../../utils/monthKeyNormalization");

// Validate the device month against its UTC offset.
function budgetWriteDate({ budgetMonth, utcOffsetMinutes }, now = new Date()) {
  if (budgetMonth === undefined && utcOffsetMinutes === undefined) return now;
  if (!Number.isInteger(utcOffsetMinutes) || utcOffsetMinutes < -720 || utcOffsetMinutes > 840) {
    return null;
  }

  const local = new Date(now.getTime() + utcOffsetMinutes * 60000);
  // Keep the selected month during recovery.
  const anchor = startOfDay(local.getUTCFullYear(), local.getUTCMonth() + 1);
  return getMonthKey(anchor) === budgetMonth ? anchor : null;
}

module.exports = { budgetWriteDate };