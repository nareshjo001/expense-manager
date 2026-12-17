// Match Custom Search even when the server uses another time zone.
jest.mock("../config/Schemas", () => ({
  ExpenseModel: { aggregate: jest.fn() }, UserModel: { findById: async id => ({ _id: id }) },
}));
jest.mock("../Controllers/GetExpenseControllers/fetchExpenses", () => ({ fetchExpense: jest.fn() }));
jest.mock("../Services/syncRecoveryService", () => ({}));
jest.mock("../utils/expenseCache", () => ({ getCache: jest.fn(), setCache: jest.fn() }));

function load(zone) {
  jest.resetModules();
  jest.doMock("../sia/config", () => ({ appTimeZone: zone }));
  return {
    ...require("../Services/ChartServices/chartRangeResolver"),
    ...require("../Services/ChartServices/chart.service"),
    ...require("../Controllers/GetExpenseControllers/fetchExpenses"),
    ...require("../Controllers/GetExpenseControllers/getbycategory"),
    ...require("../Controllers/LineChartControllers/getloggedyears"),
    ...require("../config/Schemas"),
  };
}

const row = (iso, amount = 75) => ({
  expenseDate: new Date(iso), expenseAmount: amount, expenseCategory: "Food",
});

test.each(["Asia/Kolkata", "America/New_York", "UTC"])("month edges agree with search in %s", zone => {
  const { resolveMonthRange } = load(zone);
  const { parseDateRange } = require("../utils/calendarDateRange");
  for (const [month, first, last] of [[2, "2028-02-01", "2028-02-29"], [3, "2028-03-01", "2028-03-31"], [11, "2028-11-01", "2028-11-30"]]) {
    const { dateFrom, dateTo } = parseDateRange(first, last, zone);
    expect(resolveMonthRange(2028, month)).toEqual({ startDate: dateFrom, endDate: dateTo });
  }
});

test("one millisecond separates December history and January across all chart groupings", async () => {
  const api = load("Asia/Kolkata");
  const dec = row("2026-12-31T18:29:59.999Z", 20);
  const jan = { ...row("2026-12-31T18:30:00.000Z"), expenseAmount: undefined, expenseAmountMinor: 7500 };
  const rows = [dec, jan];
  api.fetchExpense.mockImplementation(async (a,b) => rows.filter(r => r.expenseDate >= a && r.expenseDate <= b));
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await api.getByCategory({ userId: "u", query: { period: "thismonth", calendarPeriod: "2027-01" } }, res);
  const result = res.json.mock.calls[0][0];
  expect(result.data.Food).toEqual([jan]);
  expect(result.pastThreeMonths[0]).toEqual({ month: "2026-12", categories: { Food: [dec] } });
  expect(await api.getMonthlyLineChart("u", 2027)).toEqual([{month:"Jan",total:75}]);
  expect(api.groupByYear(rows)).toEqual([{year:2026,total:20},{year:2027,total:75}]);
  expect(await api.getMultiYearLineChart("u",[2026,2027])).toEqual([
    {month:"Jan",2026:0,2027:75},{month:"Dec",2026:20,2027:0},
  ]);
  api.ExpenseModel.aggregate.mockResolvedValue([]);
  await api.getloggedyears({ userId:"u" },res);
  expect(api.ExpenseModel.aggregate.mock.calls[0][0][1].$group._id.$year.timezone).toBe("Asia/Kolkata");
});

test("weekly labels keep empty gaps, Monday boundaries, partial weeks and paise", async () => {
  const api = load("Asia/Kolkata");
  const weekly = rows => {
    api.fetchExpense.mockResolvedValue(rows);
    return api.getWeeklyLineChart("u", 2028, 1);
  };
  expect(await weekly([])).toEqual([]);
  const last = row("2028-01-31T00:01:00+05:30");
  expect(await weekly([last])).toEqual([{week:"Week 6",total:75}]);
  expect(await weekly([last,row("2028-01-02T23:59:59+05:30",1),row("2028-01-03T00:00:00+05:30",0.1),
    row("2028-01-05T00:00:00+05:30",0.2)])).toEqual([
    {week:"Week 1",total:1},{week:"Week 2",total:0.3},{week:"Week 6",total:75},
  ]);
});
