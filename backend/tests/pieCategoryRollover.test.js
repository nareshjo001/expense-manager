// Pin these boundary fixtures to the app calendar, independent of the test host.
jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
const { getPieCategoryData } = require("../Controllers/PieChartControllers/getPieCategoryData");
const { getCategoryBreakdown } = require("../Services/ChartServices/chart.service");
const { getCache, setCache } = require("../utils/expenseCache");

jest.mock("../config/Schemas", () => ({ UserModel: { findById: async id => ({ _id: id }) } }));
jest.mock("../Services/ChartServices/chart.service", () => ({ getCategoryBreakdown: jest.fn() }));
jest.mock("../utils/expenseCache", () => ({ getCache: jest.fn(), setCache: jest.fn() }));

async function read(query) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await getPieCategoryData({ userId: "test", query }, res);
  return { status: res.status.mock.calls[0][0], ...res.json.mock.calls[0][0] };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-31T23:59:00.000+05:30"));
  const cache = new Map();
  getCache.mockImplementation(async key => cache.get(key));
  setCache.mockImplementation(async (key, data) => cache.set(key, data));
  const expenses = [
    [new Date("2026-12-15T00:00:00.000+05:30"), 80], [new Date("2026-12-31T23:59:00.000+05:30"), 120],
    [new Date("2027-01-01T00:00:00.000+05:30"), 75], [new Date("2027-02-01T00:00:00.000+05:30"), 25],
  ];
  getCategoryBreakdown.mockImplementation(async ({ startDate, endDate, type }) => {
    const rows = expenses.filter(([date]) => date >= startDate && date <= endDate);
    const total = type === "count" ? rows.length : rows.reduce((sum, [, n]) => sum + n, 0);
    return [{ category: "Food", total }];
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test.each([["total", 200, 75], ["count", 2, 1]])(
  "legacy monthly %s requests start a new cache entry in January", async (type, oldValue, newValue) => {
    expect((await read({ type })).data[0].total).toBe(oldValue);
    await read({ type });
    expect(getCategoryBreakdown).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60000);
    expect((await read({ type })).data[0].total).toBe(newValue);
    expect(getCategoryBreakdown).toHaveBeenCalledTimes(2);
  }
);

test("explicit months work before server midnight and stay distinct from years and counts", async () => {
  expect((await read({ month: "2026-12" })).data[0].total).toBe(200);
  expect((await read({ month: "2027-01" })).data[0].total).toBe(75);
  expect((await read({ year: "2027" })).data[0].total).toBe(100);
  expect((await read({ month: "2027-01", type: "count" })).data[0].total).toBe(1);
  expect((await read({ year: "2027", type: "count" })).data[0].total).toBe(2);
  jest.advanceTimersByTime(60000);
  expect((await read({ type: "total" })).data[0].total).toBe(75);
  expect(getCategoryBreakdown).toHaveBeenCalledTimes(5);
});

test("rejects invalid or ambiguous months before cache lookup", async () => {
  expect((await read({ month: "2027-13" })).status).toBe(400);
  expect((await read({ year: "2026", month: "2027-01" })).status).toBe(400);
  expect(getCache).not.toHaveBeenCalled();
});