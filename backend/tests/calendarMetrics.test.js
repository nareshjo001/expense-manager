"use strict";

jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
jest.mock("../config/Schemas", () => ({
  UserModel: { findById: async () => ({ _id: "mock" }) },
  IncomeModel: { find: () => ({ sort: async () => [{ incomeAmount: 1000 }] }) },
  ExpenseModel: { find: () => ({ sort: async () => [{ expenseAmount: 75 }] }) },
}));

const { getInsightsCard } = require("../Controllers/IncomeControllers/insightsCard");
const { analyze } = require("../analytics/analyzers/spendingAnalyzer");
const { dayOrdinal } = require("../utils/appCalendar");

afterEach(() => jest.useRealTimers());

test.each([
  ["current_month", "2027-01-01T00:00:00", "13 Jan 2027"],
  ["current_month", "2027-01-01T23:59:59", "13 Jan 2027"],
  ["financial_year", "2027-04-01T00:01:00", "13 Apr 2027"],
])("runway counts the first day exactly once for %s at %s", async (period, time, expected) => {
  jest.useFakeTimers().setSystemTime(new Date(time + "+05:30"));
  const json = jest.fn();
  await getInsightsCard({ userId: "mock", body: { period } }, { json });
  expect(json.mock.calls[0][0].data.runwayData).toMatchObject({
    averageDailyExpense: 75, runwayDays: 12, estimatedExhaustionDate: expected,
  });
});

test("28 local dates make four complete weeks, including a late first entry", () => {
  const rows = Array.from({ length: 28 }, (_, index) => ({
    expenseDate: new Date(Date.UTC(2027, 1, index + 1, index === 0 ? 17 : 0)),
    expenseAmount: 75,
  }));
  const asOfDate = new Date("2027-02-28T23:59:00+05:30");
  const result = analyze(rows, { asOfDate });
  expect(result.trackingDays).toBe(28);
  expect(result.stability.weeklyTotals).toEqual([525, 525, 525, 525]);
  expect(result.stability.coefficientOfVariation).toBe(0);
  expect(analyze(rows.slice(0, 13), { asOfDate: new Date("2027-02-13T23:59:00+05:30") })
    .stability.reason).toBe("INSUFFICIENT_TRACKING_DAYS");
});

test("a reporting day advances at local midnight, including leap day", () => {
  const before = dayOrdinal(new Date("2028-02-28T23:59:59+05:30"));
  expect(dayOrdinal(new Date("2028-03-01T00:00:00+05:30")) - before).toBe(2);
});
