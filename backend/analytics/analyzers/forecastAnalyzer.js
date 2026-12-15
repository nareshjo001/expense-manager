"use strict";

const { monthOrdinal, monthLabel, startOfMonth } = require("../../utils/appCalendar");

const { forecast: RULES } = require("./scores/forecastRules");
const { fitRobustTrend } = require("./robustTrend");
const categoryForecastAllocator = require("./categoryForecastAllocator");
const forecastBudgetRisk = require("./forecastBudgetRisk");

const { roundMoney: round2 } = require("../../utils/money");

const parseAnchorDate = (value) => {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const MONTH_KEY_PATTERN = /^(-?\d+)-(\d+)$/;
function monthKeyToOrdinal(monthKey) {
  const match = typeof monthKey === "string" ? MONTH_KEY_PATTERN.exec(monthKey) : null;
  if (!match) return null;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]);
  if (!Number.isFinite(year) || !Number.isFinite(monthIndex)) return null;
  return year * 12 + monthIndex;
}

function dateToOrdinal(date) {
  return monthOrdinal(date);
}

function sanitizeMonthlySeries(monthlySeries) {
  const source = Array.isArray(monthlySeries) ? monthlySeries : [];
  const byOrdinal = new Map();

  for (const entry of source) {
    if (!entry || typeof entry !== "object") continue;
    const ordinal = monthKeyToOrdinal(entry.monthKey);
    if (ordinal === null) continue;
    let amount;
    try {
      amount = Number(entry.totalAmount);
    } catch {
      continue;
    }
    if (!Number.isFinite(amount)) continue;
    byOrdinal.set(ordinal, (byOrdinal.get(ordinal) ?? 0) + amount);
  }

  const points = [...byOrdinal.entries()]
    .map(([ordinal, total]) => ({ ordinal, total }))
    .sort((a, b) => a.ordinal - b.ordinal);

  return points.length > RULES.maxHistoryMonths
    ? points.slice(points.length - RULES.maxHistoryMonths)
    : points;
}

function projectHorizonTotal(intercept, slope, anchorOrdinal, horizonMonths) {
  let total = 0;
  for (let h = 0; h < horizonMonths; h += 1) {
    total += intercept + slope * (anchorOrdinal + h);
  }
  return total;
}

function buildHorizon({ horizonMonths, minHistoryMonths, reasonCode, historyMonthsUsed, anchorOrdinal, intercept, slope, residualMad }) {
  if (historyMonthsUsed < minHistoryMonths) {
    return {
      hasData: false,
      reasonCode,
      method: RULES.methodVersion,
      estimate: null,
      range: null,
      historyMonthsUsed,
      horizonMonths,
    };
  }

  const rawEstimate = projectHorizonTotal(intercept, slope, anchorOrdinal, horizonMonths);
  // Floor negative estimates before rounding.
  const estimate = Math.max(0, rawEstimate);

  const spread = residualMad * RULES.madScaleConstant * horizonMonths;
  const lower = Math.max(RULES.minRangeLowerBound, estimate - spread);
  const upper = Math.max(lower, estimate + spread);

  return {
    hasData: true,
    reasonCode: null,
    method: RULES.methodVersion,
    estimate: round2(estimate),
    range: { lower: round2(lower), upper: round2(upper) },
    historyMonthsUsed,
    horizonMonths,
  };
}

function nextCalendarMonthOf(date) {
  return startOfMonth(date, 1);
}

const formatMonthKey = monthLabel;

function buildDataQuality({ completedMonths, activeDays, points }) {
  const { statuses, warnings: WARN, sufficientCompletedMonths } = RULES.dataQuality;
  const warnings = [];

  if (completedMonths > 0 && completedMonths < sufficientCompletedMonths) {
    warnings.push(WARN.limitedHistory);
  }

  // Gaps in history still count as elapsed calendar months.
  if (Array.isArray(points) && points.length >= 2) {
    const span = points[points.length - 1].ordinal - points[0].ordinal + 1;
    if (span > points.length) warnings.push(WARN.historyGaps);
  }

  return {
    status: completedMonths >= sufficientCompletedMonths ? statuses.sufficient : statuses.limited,
    completedMonths,
    activeDays,
    method: RULES.methodVersion,
    warnings,
  };
}

const analyze = ({
  monthlySeries = [],
  currentPartialMonthTotal = 0,
  currentMonthStart,
  categorySeries = [],
  activeDays = 0,
  targetMonthBudget = null,
} = {}) => {
  const monthStart = parseAnchorDate(currentMonthStart);

  const partialTotal = Number(currentPartialMonthTotal);
  const safePartialTotal = Number.isFinite(partialTotal) ? round2(partialTotal) : 0;

  const currentPartialMonth = {
    included: false,
    totalSoFar: safePartialTotal,
    note: "The current, in-progress month is excluded from history and forecast estimates.",
  };

  const emptyHorizons = (anchorOrdinal = 0, intercept = 0, slope = 0, residualMad = 0, historyMonthsUsed = 0) => ({
    nextMonthForecast: buildHorizon({
      horizonMonths: 1,
      minHistoryMonths: RULES.minHistoryMonthsForNextMonth,
      reasonCode: RULES.reasonCodes.insufficientHistoryNextMonth,
      historyMonthsUsed,
      anchorOrdinal,
      intercept,
      slope,
      residualMad,
    }),
    nextQuarterForecast: buildHorizon({
      horizonMonths: 3,
      minHistoryMonths: RULES.minHistoryMonthsForNextQuarter,
      reasonCode: RULES.reasonCodes.insufficientHistoryNextQuarter,
      historyMonthsUsed,
      anchorOrdinal,
      intercept,
      slope,
      residualMad,
    }),
    nextYearForecast: buildHorizon({
      horizonMonths: 12,
      minHistoryMonths: RULES.minHistoryMonthsForNextYear,
      reasonCode: RULES.reasonCodes.insufficientHistoryNextYear,
      historyMonthsUsed,
      anchorOrdinal,
      intercept,
      slope,
      residualMad,
    }),
  });

  const safeActiveDays = Number.isFinite(Number(activeDays)) ? Math.max(0, Math.trunc(Number(activeDays))) : 0;

  if (!monthStart) {
    return {
      hasData: false,
      method: RULES.methodVersion,
      historyMonthsAvailable: 0,
      currentPartialMonth,
      targetMonth: null,
      dataQuality: buildDataQuality({ completedMonths: 0, activeDays: safeActiveDays, points: [] }),
      nextCalendarMonthForecast: {
        ...buildHorizon({
          horizonMonths: 1,
          minHistoryMonths: RULES.minHistoryMonthsForNextMonth,
          reasonCode: RULES.reasonCodes.insufficientHistoryNextMonth,
          historyMonthsUsed: 0,
          anchorOrdinal: 0,
          intercept: 0,
          slope: 0,
          residualMad: 0,
        }),
        targetMonth: null,
        categories: [],
        categoriesReasonCode: RULES.reasonCodes.noCategoryBreakdown,
      },
      budgetRisk: forecastBudgetRisk.evaluate({ predictedTotal: null, targetMonthBudget }),
      ...emptyHorizons(),
    };
  }

  // Anchor projections to the calendar even when history has gaps.
  const anchorOrdinal = dateToOrdinal(monthStart);

  const points = sanitizeMonthlySeries(monthlySeries);
  const historyMonthsUsed = points.length;

  const { slope, intercept, residualMad } = fitRobustTrend(points);

  // Keep the legacy horizons for older clients.
  const horizons = emptyHorizons(anchorOrdinal, intercept, slope, residualMad, historyMonthsUsed);

  const nextCalendarMonthStart = nextCalendarMonthOf(monthStart);
  const nextCalendarOrdinal = anchorOrdinal + 1;

  const nextCalendarMonthForecast = buildHorizon({
    horizonMonths: 1,
    minHistoryMonths: RULES.minHistoryMonthsForNextMonth,
    reasonCode: RULES.reasonCodes.insufficientHistoryNextMonth,
    historyMonthsUsed,
    anchorOrdinal: nextCalendarOrdinal,
    intercept,
    slope,
    residualMad,
  });

  const categoryBreakdown = nextCalendarMonthForecast.hasData
    ? categoryForecastAllocator.allocate({
        categorySeries,
        predictedTotal: nextCalendarMonthForecast.estimate,
        anchorOrdinal: nextCalendarOrdinal,
      })
    : { hasData: false, reasonCode: RULES.reasonCodes.noCategoryBreakdown, categories: [] };

  return {
    hasData: horizons.nextMonthForecast.hasData,
    method: RULES.methodVersion,
    historyMonthsAvailable: historyMonthsUsed,
    targetMonth: formatMonthKey(nextCalendarMonthStart),
    dataQuality: buildDataQuality({
      completedMonths: historyMonthsUsed,
      activeDays: safeActiveDays,
      points,
    }),
    nextCalendarMonthForecast: {
      ...nextCalendarMonthForecast,
      targetMonth: formatMonthKey(nextCalendarMonthStart),
      categories: categoryBreakdown.categories,
      categoriesReasonCode: categoryBreakdown.hasData ? null : categoryBreakdown.reasonCode,
    },
    budgetRisk: forecastBudgetRisk.evaluate({
      predictedTotal: nextCalendarMonthForecast.hasData ? nextCalendarMonthForecast.estimate : null,
      targetMonthBudget,
    }),
    currentPartialMonth,
    ...horizons,
  };
};

module.exports = {
  analyze,
  fitRobustTrend,
};
