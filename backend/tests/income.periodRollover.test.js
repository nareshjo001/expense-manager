"use strict";

// All three income views must identify the same app reporting range.
jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
jest.mock("../config/Schemas", () => ({
  UserModel: { findById: async () => ({ _id: "income-user" }) },
  ExpenseModel: { find: () => ({ sort: async () => [] }) },
  IncomeModel: {
    find: () => ({
      sort() { return this; },
      limit() { return this; },
      lean: async () => [],
      then(resolve) { resolve([]); },
    }),
  },
}));
const { getIncome } = require("../Controllers/IncomeControllers/getIncome");
const { getInsightsHeader } = require("../Controllers/IncomeControllers/insightsHeader");
const { getInsightsCard } = require("../Controllers/IncomeControllers/insightsCard");

async function read(handler, period) {
  const res = {
    status(code) { expect(code).toBe(200); return this; },
    json(body) { this.body = body; },
  };
  await handler({ userId: "income-user", query: { period }, body: { period } }, res);
  expect(res.body.success).toBe(true);
  return res.body;
}

afterEach(() => jest.useRealTimers());

test.each([
  ["current_month", new Date("2026-12-31T23:59:00+05:30"), "2026-12"],
  ["current_month", new Date("2027-01-01T00:01:00+05:30"), "2027-01"],
  ["financial_year", new Date("2027-03-31T23:59:00+05:30"), "2026-04"],
  ["financial_year", new Date("2027-04-01T00:01:00+05:30"), "2027-04"],
])("%s at %s reports the correct start month even for empty data", async (period, date, expected) => {
  jest.useFakeTimers().setSystemTime(date);
  for (const handler of [getIncome, getInsightsHeader, getInsightsCard]) {
    expect((await read(handler, period)).periodStart).toBe(expected);
  }
});

test("unfiltered saved sources have no reporting period", async () => {
  expect(await read(getIncome)).not.toHaveProperty("periodStart");
});
