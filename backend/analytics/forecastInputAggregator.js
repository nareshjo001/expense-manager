"use strict";

const { calendarParts, dayLabel, startOfMonth } = require("../utils/appCalendar");

const { forecast: RULES } = require("./analyzers/scores/forecastRules");
const { normalizeCategoryForGrouping } = require("../utils/categoryNormalization");

const toFiniteAmount = (value) => {
  let num;
  try {
    num = Number(value);
  } catch {
    return null;
  }
  return Number.isFinite(num) ? num : null;
};

const parseDate = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const { roundMoney: round2 } = require("../utils/money");

const monthKeyOf = (date) => {
  const { year, month } = calendarParts(date);
  return `${year}-${month - 1}`;
};

function buildCompletedMonthSeries(expensePool, monthStart) {
  if (!(monthStart instanceof Date) || Number.isNaN(monthStart.getTime())) {
    return [];
  }

  const earliestAllowed = startOfMonth(monthStart, -RULES.maxHistoryMonths);

  const totalsByKey = new Map();
  const source = Array.isArray(expensePool) ? expensePool : [];

  for (const record of source) {
    if (!record || typeof record !== "object") continue;

    const date = parseDate(record.expenseDate);
    if (!date) continue;
    if (date < earliestAllowed || date >= monthStart) continue;

    const amount = toFiniteAmount(record.expenseAmount);
    if (amount === null) continue;

    const key = monthKeyOf(date);
    totalsByKey.set(key, (totalsByKey.get(key) ?? 0) + amount);
  }

  const series = [];
  for (let i = RULES.maxHistoryMonths; i >= 1; i -= 1) {
    const bucketDate = startOfMonth(monthStart, -i);
    const key = monthKeyOf(bucketDate);
    if (totalsByKey.has(key)) {
      series.push({ monthKey: key, totalAmount: round2(totalsByKey.get(key)) });
    }
  }

  return series;
}

function computeCurrentPartialMonthTotal(currentMonthExpenses) {
  const source = Array.isArray(currentMonthExpenses) ? currentMonthExpenses : [];
  const total = source.reduce((sum, record) => {
    if (!record || typeof record !== "object") return sum;
    const amount = toFiniteAmount(record.expenseAmount);
    return amount === null ? sum : sum + amount;
  }, 0);
  return round2(total);
}

function buildCompletedMonthCategorySeries(expensePool, monthStart) {
  if (!(monthStart instanceof Date) || Number.isNaN(monthStart.getTime())) {
    return [];
  }

  const earliestAllowed = startOfMonth(monthStart, -RULES.maxHistoryMonths);

  const byCategory = new Map();
  const source = Array.isArray(expensePool) ? expensePool : [];

  for (const record of source) {
    if (!record || typeof record !== "object") continue;

    const date = parseDate(record.expenseDate);
    if (!date) continue;
    if (date < earliestAllowed || date >= monthStart) continue;

    const amount = toFiniteAmount(record.expenseAmount);
    if (amount === null) continue;

    const category = normalizeCategoryForGrouping(record.expenseCategory);

    const key = monthKeyOf(date);
    if (!byCategory.has(category)) byCategory.set(category, new Map());
    const months = byCategory.get(category);
    months.set(key, (months.get(key) ?? 0) + amount);
  }

  const canonicalMonthKeys = buildCompletedMonthSeries(expensePool, monthStart).map(
    (point) => point.monthKey
  );

  return [...byCategory.entries()]
    .map(([category, months]) => ({
      category,
      // Keep every category aligned to the same calendar months.
      monthlySeries: canonicalMonthKeys.map((key) => ({
        monthKey: key,
        totalAmount: months.has(key) ? round2(months.get(key)) : 0,
      })),
    }))
    .filter((entry) => entry.monthlySeries.length > 0)
    .sort((a, b) => (a.category < b.category ? -1 : a.category > b.category ? 1 : 0));
}

function countActiveDays(expensePool, monthStart) {
  if (!(monthStart instanceof Date) || Number.isNaN(monthStart.getTime())) {
    return 0;
  }

  const earliestAllowed = startOfMonth(monthStart, -RULES.maxHistoryMonths);

  const days = new Set();
  const source = Array.isArray(expensePool) ? expensePool : [];

  for (const record of source) {
    if (!record || typeof record !== "object") continue;

    const date = parseDate(record.expenseDate);
    if (!date) continue;
    if (date < earliestAllowed || date >= monthStart) continue;

    if (toFiniteAmount(record.expenseAmount) === null) continue;

    days.add(dayLabel(date));
  }

  return days.size;
}

module.exports = {
  buildCompletedMonthSeries,
  computeCurrentPartialMonthTotal,
  buildCompletedMonthCategorySeries,
  countActiveDays,
};
