"use strict";

// Mock storage only. Exercise both kinds of database range with real instants.
jest.mock("../config/Schemas", () => ({
  ExpenseModel: { aggregate: jest.fn(async () => [{ total: 75 }]) },
  BudgetModel: { findOneAndUpdate: jest.fn(async () => ({ spent: 75 })) },
}));
jest.mock("../Controllers/GetExpenseControllers/fetchExpenses", () => ({
  fetchExpenseRaw: jest.fn(async () => []),
}));
jest.mock("../Controllers/BudgetControllers/fetchBudgets", () => ({ fetchBudgets: async () => [] }));

function load(zone) {
  jest.resetModules();
  jest.doMock("../sia/config", () => ({ appTimeZone: zone }));
  return {
    ...require("../Services/BudgetServices/budget.service"),
    ...require("../Services/BudgetServices/categoryBudgetContract"),
    ...require("../Services/InsightServices/periodResolver"),
    ...require("../analytics/dataProvider"),
    ...require("../Controllers/GetExpenseControllers/fetchExpenses"),
    ...require("../config/Schemas"),
  };
}

afterEach(() => jest.useRealTimers());

test.each([
  ["Asia/Kolkata", "2026-12-31T18:30Z", "2027-01-31T18:30Z", "Jan 2027", "2027-01"],
  ["Asia/Kolkata", "2028-01-31T18:30Z", "2028-02-29T18:30Z", "Feb 2028", "2028-02"],
  ["America/New_York", "2027-03-01T05:00Z", "2027-04-01T04:00Z", "Mar 2027", "2027-03"],
  ["America/New_York", "2027-11-01T04:00Z", "2027-12-01T05:00Z", "Nov 2027", "2027-11"],
  ["UTC", "2027-01-01T00:00Z", "2027-02-01T00:00Z", "Jan 2027", "2027-01"],
])("%s at %s aligns budgets, reports and income", async (zone, from, to, label, month) => {
  const api = load(zone);
  const start = new Date(from), end = new Date(to);
  const before = new Date(+start - 1), last = new Date(+end - 1);
  jest.useFakeTimers().setSystemTime(start);
  expect(api.currentMonth()).toBe(month);
  expect(api.currentMonth(before)).not.toBe(month);
  expect(api.getMonthAnchorFromKey(label)).toEqual(start);
  expect(api.getMonthAnchor(last)).toEqual(start);
  expect(api.getMonthAnchor(end)).toEqual(end);
  expect(api.monthToRange(month)).toEqual({ monthStart: start, monthEnd: end });
  expect(api.resolvePeriod("current_month")).toEqual({ startDate: start, endDate: end, periodStart: month });
  await api.recalculateBudget("u", start);
  expect(api.ExpenseModel.aggregate.mock.calls[0][0][0].$match.expenseDate).toEqual({ $gte: start, $lt: end });
  expect(api.BudgetModel.findOneAndUpdate.mock.calls[0][0]).toEqual({ userId: "u", month: label });
  await api.getCurrentMonthExpenses("u");
  await api.getPreviousMonthExpenses("u");
  expect(api.fetchExpenseRaw).toHaveBeenNthCalledWith(1, start, last, "u");
  expect(api.fetchExpenseRaw.mock.calls[1][1]).toEqual(before);
  if (month.endsWith("-01")) {
    await api.getCurrentYearExpenses("u");
    await api.getPreviousYearExpenses("u");
    expect(api.fetchExpenseRaw.mock.calls[2][0]).toEqual(start);
    expect(api.fetchExpenseRaw.mock.calls[3][1]).toEqual(before);
  }
});

test("financial year changes at the first instant of April in the app", () => {
  const { resolvePeriod } = load("Asia/Kolkata");
  const april = new Date("2027-03-31T18:30:00Z");
  jest.useFakeTimers().setSystemTime(+april - 1);
  expect(resolvePeriod("financial_year").endDate).toEqual(april);
  jest.setSystemTime(april);
  expect(resolvePeriod("financial_year")).toEqual({
    startDate: april, endDate: new Date("2028-03-31T18:30:00Z"), periodStart: "2027-04",
  });
});
