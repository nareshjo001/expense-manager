const { monthOrdinal, calendarParts } = require("../../utils/appCalendar");
const toSafeNumber = (value, fallback = 0) => {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
};

const { roundMoney: round2 } = require("../../utils/money");
const { getMonthKey, parseMonthKey } = require("../../utils/monthKeyNormalization");

const calculateBudgetUtilization = ({ budget = 0, spent = 0 } = {}) => {
  const safeBudget = toSafeNumber(budget);
  const safeSpent = toSafeNumber(spent);

  if (safeBudget <= 0) {
    return {
      hasBudget: false,
      utilization: null,
      remainingBudget: null,
      budgetLeft: null,
    };
  }

  const remainingBudget = round2(safeBudget - safeSpent);

  return {
    hasBudget: true,
    utilization: round2((safeSpent / safeBudget) * 100),
    remainingBudget,
    budgetLeft: round2((remainingBudget / safeBudget) * 100),
  };
};

const STATUS_THRESHOLDS = [
  { max: 70, status: "Safe" },
  { max: 90, status: "Warning" },
  { max: 100, status: "Critical" },
  { max: Infinity, status: "Overspent" },
];

const calculateBudgetStatus = ({ budget = 0, spent = 0 } = {}) => {
  const safeBudget = toSafeNumber(budget);
  const safeSpent = toSafeNumber(spent);

  if (safeBudget <= 0) {
    return {
      isOverspent: safeSpent > 0,
      exceededBy: safeSpent > 0 ? round2(safeSpent) : 0,
      status: safeSpent > 0 ? "Overspent" : "NoBudgetSet",
    };
  }

  const utilization = (safeSpent / safeBudget) * 100;
  const isOverspent = safeSpent > safeBudget;
  const { status } = STATUS_THRESHOLDS.find((tier) => utilization <= tier.max);

  return {
    isOverspent,
    exceededBy: isOverspent ? round2(safeSpent - safeBudget) : 0,
    status,
  };
};

const calculateBudgetStreak = (history = [], asOfDate = new Date()) => {
  if (!Array.isArray(history)) {
    return { currentStreak: 0, longestStreak: 0, streakBrokenReason: "INVALID_HISTORY" };
  }

  // Use consecutive month numbers across year boundaries.
  const current = monthOrdinal(asOfDate);
  const qualifying = new Set();
  let hasCurrentBudget = false;
  for (const entry of history) {
    const key = parseMonthKey(entry?.month);
    if (!key) continue;
    const month = key.year * 12 + key.monthIndex0Based;
    const budget = toSafeNumber(entry.budget);
    if (month > current || budget <= 0) continue;
    if (month === current) hasCurrentBudget = true;
    if (toSafeNumber(entry.spent) <= budget) qualifying.add(month);
  }

  let previous;
  let running = 0;
  let currentStreak = 0;
  let longestStreak = 0;
  for (const month of [...qualifying].sort((a, b) => a - b)) {
    running = previous === month - 1 ? running + 1 : 1;
    longestStreak = Math.max(longestStreak, running);
    if (month === current) currentStreak = running;
    previous = month;
  }

  return {
    currentStreak,
    longestStreak,
    streakBrokenReason: hasCurrentBudget ? null : "NO_BUDGET_THIS_MONTH",
  };
};

const calculateBudgetProjection = (
  { budget = 0, spent = 0 } = {},
  dailyAverage = 0,
  daysInMonth = 30,
  asOfDate = new Date(),
) => {
  const safeBudget = toSafeNumber(budget);
  const safeSpent = toSafeNumber(spent);
  const safeDailyAvg = toSafeNumber(dailyAverage);
  const safeDaysInMonth = toSafeNumber(daysInMonth, 30);

  if (safeDailyAvg <= 0 || safeDaysInMonth <= 0) {
    return {
      projectedSpent: round2(safeSpent),
      projectedOverspend: 0,
      projectedOverspendPercent: 0,
      daysUntilExhaustion: null,
      projectionReliable: false,
      projectionStatus: "Unknown",
    };
  }

  const today = asOfDate instanceof Date && !Number.isNaN(asOfDate.getTime()) ? asOfDate : new Date();
  const daysElapsed = calendarParts(today).day;

  const projectedSpent =
    daysElapsed && daysElapsed > 0
      ? safeSpent + safeDailyAvg * Math.max(0, safeDaysInMonth - daysElapsed)
      : safeDailyAvg * safeDaysInMonth;

  const projectedOverspend = Math.max(0, projectedSpent - safeBudget);
  const projectedOverspendPercent = safeBudget > 0 ? round2((projectedOverspend / safeBudget) * 100) : 0;

  let daysUntilExhaustion = null;
  if (safeBudget > 0) {
    daysUntilExhaustion = safeSpent >= safeBudget ? 0 : Math.floor((safeBudget - safeSpent) / safeDailyAvg);
  }

  let projectionStatus = "OnTrack";
  if (safeBudget <= 0) {
    projectionStatus = "NoBudget";
  } else if (projectedOverspend > 0) {
    projectionStatus = "ProjectedOverspend";
  } else if (projectedSpent >= safeBudget * 0.9) {
    projectionStatus = "AtRisk";
  }

  return {
    projectedSpent: round2(projectedSpent),
    projectedOverspend: round2(projectedOverspend),
    projectedOverspendPercent,
    daysUntilExhaustion,
    projectionReliable: true,
    projectionStatus,
  };
};

const analyze = ({ history = [], spending = {}, daysInMonth = 30, asOfDate } = {}) => {

  const now = asOfDate instanceof Date && !Number.isNaN(asOfDate.getTime()) ? asOfDate : new Date();

  const currentMonthKey = getMonthKey(now);

  const currentMonth =
    history.find(({ month }) => month === currentMonthKey) ??
    { budget: 0, spent: 0 };

  return {
    hasData: true,
    budget: currentMonth.budget,
    spent: currentMonth.spent,
    ...calculateBudgetUtilization(currentMonth),
    ...calculateBudgetStatus(currentMonth),
    ...calculateBudgetStreak(history, now),
    ...calculateBudgetProjection(currentMonth, spending.dailyAverage, daysInMonth, now),
  };
};

module.exports = {
  calculateBudgetUtilization,
  calculateBudgetStatus,
  calculateBudgetStreak,
  calculateBudgetProjection,
  analyze,
  STATUS_THRESHOLDS,
};
