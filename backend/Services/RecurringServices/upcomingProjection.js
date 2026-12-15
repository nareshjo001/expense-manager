"use strict";

const { resolveTimeZone } = require("../../utils/timeZone");

const MAX_PROJECTION_DAYS = 366;

// Keep date advancement in sync with the worker.
function advanceOneMonth(dueDate) {
  return new Date(
    Date.UTC(dueDate.getUTCFullYear(), dueDate.getUTCMonth() + 1, 1, 0, 0, 0)
  );
}

// Each daily run catches up one overdue occurrence per schedule.
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function addDays(date, days) {
  return new Date(date.getTime() + days * MS_PER_DAY);
}

function calendarDateInZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
  return parts;
}

// Look past skipped slots without moving the worker's cursor.
function nextPayment(definition, timeZone, start = definition.nextDueDate) {
  if (!start || definition.status === "ended") return null;
  let due = new Date(start);
  const skipped = new Set(definition.skippedDates || []);
  const end = definition.endDate && new Date(definition.endDate);
  while (Number.isFinite(due.getTime()) && (!end || due <= end)) {
    const day = calendarDateInZone(due, timeZone);
    if (!skipped.has(day)) return { due, day };
    due = advanceOneMonth(due);
  }
  return null;
}

function projectDefinition(definition, { from, to, now, timeZone, overdueRank }) {
  const occurrences = [];
  if (!definition || !definition.nextDueDate) return { occurrences, overdueCount: 0 };

  let due = new Date(definition.nextDueDate);
  if (Number.isNaN(due.getTime())) return { occurrences, overdueCount: 0 };

  let overdueCount = 0;
  let rank = overdueRank;

  let iterations = 0;
  const MAX_ITERATIONS = 2000;

  while (due <= to && iterations < MAX_ITERATIONS) {
    if (definition.endDate && due > new Date(definition.endDate)) break;

    iterations += 1;

    const currentCalendarDate = calendarDateInZone(due, timeZone);
    if (Array.isArray(definition.skippedDates) && definition.skippedDates.includes(currentCalendarDate)) {
      due = advanceOneMonth(due);
      continue;
    }

    const isOverdue = due <= now;
    if (isOverdue) {
      overdueCount += 1;
      rank += 1;
    }

    if (due >= from) {
      const expectedCreationDate = isOverdue ? addDays(now, rank) : due;

      occurrences.push({
        recurringId: String(definition._id),
        expenseId: definition.expenseId ? String(definition.expenseId) : null,
        expenseName: definition.expenseName,
        expenseCategory: definition.expenseCategory,
        expenseAmount: definition.expenseAmount,
        expenseAmountMinor:
          typeof definition.expenseAmountMinor === "number" ? definition.expenseAmountMinor : null,
        dueDate: due.toISOString(),
        dueCalendarDate: currentCalendarDate,
        expectedExpenseDate: expectedCreationDate.toISOString(),
        overdue: isOverdue,
        scheduleVersion:
          typeof definition.scheduleVersion === "number" ? definition.scheduleVersion : 0,
      });
    }

    due = advanceOneMonth(due);
  }

  const next = due > to ? nextPayment(definition, timeZone, due) : null;
  return { occurrences, overdueCount, nextOutside: next?.due ?? null };
}

function projectUpcoming(definitions, { from, to, now = new Date(), timeZone } = {}) {
  const zone = resolveTimeZone(timeZone || process.env.APP_TIME_ZONE);
  const windowStart = from instanceof Date ? from : new Date(from);
  const windowEnd = to instanceof Date ? to : new Date(to);

  const list = Array.isArray(definitions) ? definitions : [];

  // All overdue schedules advance together on each daily run.
  const all = [];
  let totalOverdue = 0;
  let nextEntry = null;

  for (const definition of list) {
    const { occurrences, overdueCount, nextOutside } = projectDefinition(definition, {
      from: windowStart,
      to: windowEnd,
      now,
      timeZone: zone,
      overdueRank: 0,
    });
    if (nextOutside && (!nextEntry || nextOutside < nextEntry)) nextEntry = nextOutside;
    all.push(...occurrences);
    totalOverdue += overdueCount;
  }

  all.sort((a, b) => {
    if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    return a.recurringId < b.recurringId ? -1 : 1;
  });

  const totalMinor = all.reduce(
    (sum, o) => (typeof o.expenseAmountMinor === "number" ? sum + o.expenseAmountMinor : sum),
    0
  );

  return {
    occurrences: all,
    nextEntry,
    summary: {
      count: all.length,
      overdueCount: totalOverdue,
      definitionCount: list.length,
      // Sum in paise to avoid rounding drift.
      totalMinor,
      timeZone: zone,
    },
  };
}

module.exports = {
  projectUpcoming,
  projectDefinition,
  nextPayment,
  advanceOneMonth,
  calendarDateInZone,
  resolveTimeZone,
  MAX_PROJECTION_DAYS,
};
