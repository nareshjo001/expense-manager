"use strict";

jest.mock("../sia/config", () => ({
  ...jest.requireActual("../sia/config"),
  appTimeZone: "Asia/Kolkata",
}));

jest.mock("../cache/reportCache", () => ({ getWithRevision: jest.fn(), set: jest.fn() }));
jest.mock("../models/Report", () => ({ findOne: jest.fn(), findOneAndUpdate: jest.fn() }));
jest.mock("../models/PendingSync", () => ({ findOne: jest.fn() }));
jest.mock("../analytics/dataProvider", () => ({
  getCurrentMonthExpenses: jest.fn(async () => []),
  getPreviousMonthExpenses: async () => [],
  getCurrentYearExpenses: async () => [],
  getPreviousYearExpenses: async () => [],
  getAllBudgets: jest.fn(async () => []),
}));
jest.mock("../Services/RecurringServices/recurringStateService", () => ({
  annotateRecurringState: async (_userId, expenses) => expenses,
}));
jest.mock("../sia/financialQueryService", () => ({
  getIncomeTotal: async () => ({ hasData: true, value: 0, count: 0 }),
  getIncomeBreakdown: async () => ({ hasData: false }),
  getExpenseTotal: jest.fn(),
}));

const cache = require("../cache/reportCache");
const Report = require("../models/Report");
const PendingSync = require("../models/PendingSync");
const provider = require("../analytics/dataProvider");
const queries = require("../sia/financialQueryService");
const { CURRENT_REPORT_VERSION } = require("../analytics/reportContractVersion");
const { getReport } = require("../Services/reportService");
const { buildFinancialSnapshot } = require("../sia/financialSnapshotService");

const user = "rollover-user";
const lean = value => ({ lean: async () => value });
const timeZone = "Asia/Kolkata";
function fixture(date, totalSpent = 123) {
  const label = new Intl.DateTimeFormat("sv-SE", { timeZone }).format(date);
  return {
    metadata: {
      version: CURRENT_REPORT_VERSION,
      generatedAt: date.toISOString(),
      reportPeriod: { month: Number(label.slice(5, 7)), year: Number(label.slice(0, 4)) },
    },
    summary: { totalSpent },
    syncRevision: 7,
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-01T00:05:00+05:30"));
  PendingSync.findOne.mockReturnValue(lean({ revision: 7, reportPending: false }));
  cache.getWithRevision.mockResolvedValue(null);
  Report.findOneAndUpdate.mockImplementation((_filter, update) => lean({ ...update.$set, syncRevision: 7 }));
  queries.getExpenseTotal.mockResolvedValue({ hasData: true, value: 0, count: 0 });
});
afterEach(() => jest.useRealTimers());

test.each(["warm", "empty"])("November spending is absent from December SIA with %s Redis", async state => {
  const previous = fixture(new Date("2026-11-30T23:55:00+05:30"));
  Report.findOne.mockReturnValue(lean(previous));
  if (state === "warm") cache.getWithRevision.mockResolvedValue({ payload: previous, revision: 7 });

  const result = await buildFinancialSnapshot(user, { timeZone });
  expect(result.ok).toBe(true);
  expect(result.snapshot.period.label).toBe("this month");
  expect(result.snapshot.analytics.spending.hasData).toBe(false);
  expect(result.snapshot.analytics.summary.totalSpent).toBeUndefined();
  expect(provider.getCurrentMonthExpenses).toHaveBeenCalledTimes(1);
  expect(queries.getExpenseTotal).not.toHaveBeenCalled();
  expect(cache.set).toHaveBeenCalledWith(user, expect.objectContaining({
    metadata: expect.objectContaining({ reportPeriod: { month: 12, year: 2026 } }),
  }), 7);
});

test.each(["warm", "empty"])("a new day refreshes daily metrics with %s Redis", async state => {
  jest.setSystemTime(new Date("2026-12-02T00:01:00+05:30"));
  const yesterday = fixture(new Date("2026-12-01T23:59:00+05:30"));
  Report.findOne.mockReturnValue(lean(yesterday));
  if (state === "warm") cache.getWithRevision.mockResolvedValue({ payload: yesterday, revision: 7 });
  const result = await getReport(user);
  expect(result.metadata.generatedAt).toBe(new Date().toISOString());
  expect(Report.findOneAndUpdate).toHaveBeenCalledTimes(1);
});

test.each([
  ["wrong month", { reportPeriod: { month: 11, year: 2026 } }],
  ["wrong year", { reportPeriod: { month: 12, year: 2025 } }],
  ["missing period", { reportPeriod: undefined }],
  ["missing timestamp", { generatedAt: undefined }],
  ["invalid timestamp", { generatedAt: "bad date" }],
])("a cache entry with %s falls through to today's stored report", async (_case, fields) => {
  const invalid = fixture(new Date());
  Object.assign(invalid.metadata, fields);
  cache.getWithRevision.mockResolvedValue({ payload: invalid, revision: 7 });
  const fresh = fixture(new Date(), 20);
  Report.findOne.mockReturnValue(lean(fresh));
  expect(await getReport(user)).toEqual(fresh);
  expect(cache.set).toHaveBeenCalledWith(user, fresh, 7);
  expect(Report.findOneAndUpdate).not.toHaveBeenCalled();
});

test("a year rollover returns only January spending and reuses the refreshed cache", async () => {
  jest.setSystemTime(new Date("2027-01-01T08:00:00+05:30"));
  const december = fixture(new Date("2026-12-31T23:55:00+05:30"));
  Report.findOne.mockReturnValue(lean(december));
  provider.getCurrentMonthExpenses.mockResolvedValueOnce([{
    expenseDate: new Date("2027-01-01T07:00:00+05:30"), expenseCategory: "Food", expenseAmount: 42,
  }]);
  const result = await buildFinancialSnapshot(user, { timeZone });
  expect(result.snapshot.analytics.summary.totalSpent).toBe(42);
  const [, payload, revision] = cache.set.mock.calls[0];
  cache.getWithRevision.mockResolvedValue({ payload, revision });
  expect((await getReport(user)).summary.totalSpent).toBe(42);
  expect(Report.findOne).toHaveBeenCalledTimes(1);
  expect(provider.getCurrentMonthExpenses).toHaveBeenCalledTimes(1);
});

test("a same-day v10 streak is recalculated and cached at the existing data revision", async () => {
  jest.setSystemTime(new Date("2027-01-10T12:00:00+05:30"));
  const old = fixture(new Date(), 0);
  old.metadata.version = 10;
  old.budgets = { currentStreak: 2 };
  cache.getWithRevision.mockResolvedValue({ payload: old, revision: 7 });
  Report.findOne.mockReturnValue(lean(old));
  provider.getAllBudgets.mockResolvedValueOnce([
    { month: "Oct 2026", budget: 1000, spent: 800 },
    { month: "Nov 2026", budget: 1000, spent: 1150 },
    { month: "Dec 2026", budget: 1000, spent: 1050 },
    { month: "Jan 2027", budget: 1000, spent: 0 },
  ]);

  const result = await getReport(user);
  expect(result.budgets.currentStreak).toBe(1);
  expect(result.metadata.version).toBe(CURRENT_REPORT_VERSION);
  expect(Report.findOneAndUpdate.mock.calls[0][0].$or).toContainEqual({ syncRevision: { $lte: 7 } });
  expect(cache.set).toHaveBeenCalledWith(user, result, 7);
});

test("a concurrent report update wins over a slower rollover", async () => {
  const old = fixture(new Date("2026-11-30T23:00:00+05:30"));
  const newer = { ...fixture(new Date(), 55), syncRevision: 8 };
  Report.findOne.mockReturnValueOnce(lean(old)).mockReturnValue(lean(newer));
  Report.findOneAndUpdate.mockReturnValueOnce(lean(null));
  expect(await getReport(user)).toEqual(newer);
  expect(Report.findOneAndUpdate.mock.calls[0][0].$or).toContainEqual({ syncRevision: { $lte: 7 } });
  expect(cache.set).not.toHaveBeenCalled();
});

test("a valid same-day hit still avoids storage and generation", async () => {
  const current = fixture(new Date("2026-12-01T00:01:00+05:30"));
  cache.getWithRevision.mockResolvedValue({ payload: current, revision: 7 });
  expect(await getReport(user)).toEqual(current);
  expect(Report.findOne).not.toHaveBeenCalled();
  expect(provider.getCurrentMonthExpenses).not.toHaveBeenCalled();
});

test("SIA uses its exact month when the report calendar is still in November", async () => {
  const now = new Date("2026-11-30T19:00:00.000Z");
  const read = jest.spyOn(require("../Services/reportService"), "getReport").mockResolvedValue({
    metadata: { generatedAt: now.toISOString(), reportPeriod: { year: 2026, month: 11 } },
    summary: { totalSpent: 123 }, trends: { old: true },
  });
  try {
    const result = await buildFinancialSnapshot(user, { now, timeZone: "Asia/Kolkata" });
    expect(result.snapshot.analytics.summary).toEqual({ totalSpent: 0, transactionCount: 0 });
    expect(result.snapshot.analytics.trends).toBeUndefined();
    expect(queries.getExpenseTotal).toHaveBeenCalledWith(user, expect.objectContaining({
      start: new Date("2026-11-30T18:30:00.000Z"), end: new Date("2026-12-31T18:30:00.000Z"),
    }));
  } finally {
    read.mockRestore();
  }
});
