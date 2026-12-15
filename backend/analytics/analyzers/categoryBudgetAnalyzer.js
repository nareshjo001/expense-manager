"use strict";

const { calendarParts } = require("../../utils/appCalendar");

const {
  ROLLOVER_POLICY,
  currentMonth,
  monthDiff,
  monthToRange,
  utilizationPercent,
  statusForMinor,
} = require("../../Services/BudgetServices/categoryBudgetContract");

const DAY_MS = 24 * 60 * 60 * 1000;
const AT_RISK_PROJECTED_STATUSES = new Set(["Critical", "Overspent"]);

const toMinor = (value) => (Number.isFinite(value) ? value : 0);

const compareStrings = (a, b) => {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
};

const daysInMonthOf = (month) => {
  const { monthStart, monthEnd } = monthToRange(month);
  return Math.round((monthEnd.getTime() - monthStart.getTime()) / DAY_MS);
};

const calculateProjectedSpentMinor = ({ spentMinor, month, now }) => {
  const offset = monthDiff(currentMonth(now), month);
  if (offset > 0) return null;
  if (offset < 0) return spentMinor;

  const daysElapsed = Math.max(1, calendarParts(now).day);
  const daysInMonth = daysInMonthOf(month);
  return Math.round((spentMinor / daysElapsed) * daysInMonth);
};

const analyzeAllocation = ({ allocation, spentByCategory, month, now }) => {
  const category = allocation.category;
  const amountMinor = toMinor(allocation.amountMinor);
  const spentMinor = toMinor(spentByCategory.get(category));
  const utilization = utilizationPercent(spentMinor, amountMinor);
  const status = statusForMinor(spentMinor, amountMinor);

  const projectedSpentMinor = calculateProjectedSpentMinor({ spentMinor, month, now });
  const projectedStatus =
    projectedSpentMinor === null ? null : statusForMinor(projectedSpentMinor, amountMinor);

  return {
    id: String(allocation._id ?? allocation.id),
    category,
    amountMinor,
    spentMinor,
    remainingMinor: amountMinor - spentMinor,
    utilization,
    status,
    projectedSpentMinor,
    projectedStatus,
    // Only a month still in progress can be at risk.
    atRisk:
      month === currentMonth(now) &&
      status !== "Overspent" &&
      AT_RISK_PROJECTED_STATUSES.has(projectedStatus),
  };
};

const compareCategories = (a, b) => {
  const ua = Number.isFinite(a.utilization) ? a.utilization : -Infinity;
  const ub = Number.isFinite(b.utilization) ? b.utilization : -Infinity;
  if (ua !== ub) return ub - ua;
  return compareStrings(a.category, b.category) || compareStrings(a.id, b.id);
};

const compareUnbudgeted = (a, b) =>
  b.spentMinor - a.spentMinor || compareStrings(a.category, b.category);

const calculateTotals = ({ categories, totalSpentMinor, totalBudgetMinor, spentByCategory }) => {
  const allocatedMinor = categories.reduce((sum, c) => sum + c.amountMinor, 0);

  const budgetedCategories = new Set(categories.map((c) => c.category));
  let budgetedSpentMinor = 0;
  for (const category of budgetedCategories) {
    budgetedSpentMinor += toMinor(spentByCategory.get(category));
  }

  // Separate reads can briefly disagree during a write.
  const safeTotalSpentMinor = toMinor(totalSpentMinor);
  const unbudgetedSpentMinor = Math.max(0, safeTotalSpentMinor - budgetedSpentMinor);

  const hasTotal = Number.isFinite(totalBudgetMinor);
  const total = hasTotal ? totalBudgetMinor : null;
  const overAllocated = hasTotal && allocatedMinor > total;

  return {
    totalBudgetMinor: total,
    allocatedMinor,
    unallocatedMinor: hasTotal ? Math.max(0, total - allocatedMinor) : null,
    overAllocated,
    overAllocatedByMinor: overAllocated ? allocatedMinor - total : 0,
    budgetedSpentMinor,
    unbudgetedSpentMinor,
    totalSpentMinor: safeTotalSpentMinor,
  };
};

const analyzeCategoryBudgets = ({
  month,
  allocations = [],
  spentByCategory = new Map(),
  totalSpentMinor = 0,
  totalBudgetMinor = null,
  now,
  writable = false,
} = {}) => {
  const safeAllocations = Array.isArray(allocations) ? allocations : [];
  const safeSpent = spentByCategory instanceof Map ? spentByCategory : new Map();

  const categories = safeAllocations
    .map((allocation) => analyzeAllocation({ allocation, spentByCategory: safeSpent, month, now }))
    .sort(compareCategories);

  const budgetedCategories = new Set(categories.map((c) => c.category));
  const unbudgetedCategories = [];
  for (const [category, spentMinor] of safeSpent) {
    if (budgetedCategories.has(category)) continue;
    if (!(Number.isFinite(spentMinor) && spentMinor > 0)) continue;
    unbudgetedCategories.push({ category, spentMinor });
  }
  unbudgetedCategories.sort(compareUnbudgeted);

  return {
    month,
    writable: Boolean(writable),
    rolloverPolicy: ROLLOVER_POLICY,
    asOfDate: now.toISOString(),
    totals: calculateTotals({
      categories,
      totalSpentMinor,
      totalBudgetMinor,
      spentByCategory: safeSpent,
    }),
    categories,
    unbudgetedCategories,
  };
};

module.exports = {
  analyzeCategoryBudgets,
  calculateProjectedSpentMinor,
  daysInMonthOf,
};
