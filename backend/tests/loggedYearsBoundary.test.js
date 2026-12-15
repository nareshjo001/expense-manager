// Pin these boundary fixtures to the app calendar, independent of the test host.
jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
const { getloggedyears } = require("../Controllers/LineChartControllers/getloggedyears");
const { ExpenseModel } = require("../config/Schemas");
const { groupByYear } = require("../Services/ChartServices/chart.service");

jest.mock("../config/Schemas", () => ({
  UserModel: { findById: async id => ({ _id: id }) },
  ExpenseModel: { aggregate: jest.fn() },
}));
jest.mock("../Controllers/GetExpenseControllers/fetchExpenses", () => ({}));
jest.mock("../Services/syncRecoveryService", () => ({}));

test("comparison options use the same year as app calendar chart totals across midnight", async () => {
  const rows = [new Date("2026-12-31T23:59:00.000+05:30"), new Date("2027-01-01T00:01:00.000+05:30")]
    .map(expenseDate => ({ expenseDate, expenseAmount: 75 }));
  ExpenseModel.aggregate.mockImplementation(async stages => {
    const year = stages[1].$group._id.$year;
    const zone = year.timezone || "UTC";
    const formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric" });
    return [...new Set(rows.map(row => Number(formatter.format(row.expenseDate))))].sort().map(_id => ({ _id }));
  });
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await getloggedyears({ userId: "u" }, res);
  expect(res.json.mock.calls[0][0].data).toEqual(groupByYear(rows).map(row => row.year));
  expect(ExpenseModel.aggregate.mock.calls[0][0]).toEqual([
    { $match: { userId: "u" } },
    { $group: { _id: { $year: { date: "$expenseDate", timezone: "Asia/Kolkata" } } } },
    { $sort: { _id: 1 } },
  ]);
});