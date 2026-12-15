// Pin these boundary fixtures to the app calendar, independent of the test host.
jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
const { getByCategory } = require("../Controllers/GetExpenseControllers/getbycategory");
const { fetchExpense } = require("../Controllers/GetExpenseControllers/fetchExpenses");
const { getCache, setCache } = require("../utils/expenseCache");

jest.mock("../config/Schemas", () => ({ UserModel: { findById: async id => ({ _id: id }) } }));
jest.mock("../Controllers/GetExpenseControllers/fetchExpenses", () => ({ fetchExpense: jest.fn() }));
jest.mock("../utils/expenseCache", () => ({ getCache: jest.fn(), setCache: jest.fn() }));

const row = (name, date) => ({ expenseName: name, expenseCategory: "Food", expenseDate: date });
const dec = row("Coffee", new Date("2026-12-31T12:00:00.000+05:30"));
const jan = row("Tea", new Date("2027-01-01T00:00:00.000+05:30"));
async function read(period, calendarPeriod) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await getByCategory({ userId: "test", query: { period, calendarPeriod } }, res);
  return { status: res.status.mock.calls[0][0], ...res.json.mock.calls[0][0] };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-31T23:59:00.000+05:30"));
  const cache = new Map();
  getCache.mockImplementation(async key => cache.get(key));
  setCache.mockImplementation(async (key, value) => cache.set(key, value));
  fetchExpense.mockImplementation(async (from, to) =>
    [dec, jan].filter(r => r.expenseDate >= from && r.expenseDate <= to));
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test.each(["thismonth", "thisyear"])("%s crosses New Year despite a warm cache", async period => {
  expect((await read(period)).data.Food).toEqual([dec]);
  await read(period);
  expect(fetchExpense).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(60000);
  expect((await read(period)).data.Food).toEqual([jan]);
  expect(fetchExpense).toHaveBeenCalledTimes(2);
});

test("the device can reach January first, including the three previous months", async () => {
  await read("thismonth", "2026-12");
  const result = await read("thismonth", "2027-01");
  expect(result.data.Food).toEqual([jan]);
  expect(result.pastThreeMonths.map(h => h.month)).toEqual(["2026-12", "2026-11", "2026-10"]);
  expect(result.pastThreeMonths[0].categories.Food).toEqual([dec]);
  expect((await read("thisyear", "2027")).data.Food).toEqual([jan]);
});

test("invalid explicit calendar periods never reach the cache", async () => {
  expect((await read("thismonth", "2026-13")).status).toBe(400);
  expect((await read("thisyear", "2027-01")).status).toBe(400);
  expect(getCache).not.toHaveBeenCalled();
});