const { lastWeekExpense } = require("../Controllers/GetExpenseControllers/lastweekexpense");
const { fetchExpense } = require("../Controllers/GetExpenseControllers/fetchExpenses");
const { getCache, setCache } = require("../utils/expenseCache");

jest.mock("../config/Schemas", () => ({ UserModel: { findById: async id => ({ _id: id }) },
  ExpenseModel: { findOne: jest.fn() } }));
jest.mock("../Controllers/GetExpenseControllers/fetchExpenses", () => ({ fetchExpense: jest.fn() }));
jest.mock("../utils/expenseCache", () => ({ getCache: jest.fn(), setCache: jest.fn() }));
jest.mock("../utils/logger", () => ({ logEvent: jest.fn() }));

const row = (name, amount, age) => ({
  expenseName: name, expenseAmount: amount,
  expenseDate: new Date(2027, 0, 1 - age, 12, 0, 30),
});
let rows;
async function read() {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await lastWeekExpense({ userId: "test" }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  return res.json.mock.calls[0][0];
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2027, 0, 1, 12));
  const cache = new Map();
  getCache.mockImplementation(async key => cache.get(key));
  setCache.mockImplementation(async (key, data) => cache.set(key, JSON.parse(JSON.stringify(data))));
  require("../config/Schemas").ExpenseModel.findOne.mockImplementation(({ userId, expenseDate }) => {
    expect(userId).toBe("test");
    expect(expenseDate.$gt.getTime()).toBe(Date.now());
    const query = {
      sort: order => { expect(order).toEqual({ expenseDate: 1 }); return query; },
      lean: async () => rows.filter(r => r.expenseDate > expenseDate.$gt)
        .sort((a, b) => a.expenseDate - b.expenseDate)[0] || null,
    };
    return query;
  });
  rows = [row("Coffee", 120, 1), row("Bread", 80, 7)];
  fetchExpense.mockImplementation(async (from, to) =>
    rows.filter(r => r.expenseDate >= from && r.expenseDate <= to));
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test("a warm cache respects the inclusive last millisecond then moves all expired rows to last week's comparison", async () => {
  rows.push(row("Lunch", 90, 7));
  const first = await read();
  expect(first.data).toHaveLength(3);
  jest.advanceTimersByTime(30000);
  const boundary = await read();
  expect(boundary.data).toHaveLength(3);
  expect(fetchExpense).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1);
  const next = await read();
  expect(next.data.map(e => e.expenseName)).toEqual(["Coffee"]);
  expect(next.previousData.map(e => e.expenseName)).toEqual(["Bread", "Lunch"]);
  expect(fetchExpense).toHaveBeenCalledTimes(2);
  expect(first.refreshAfterMs).toBe(30001);
  expect(boundary.refreshAfterMs).toBe(1);
  expect(next.refreshAfterMs).toBeGreaterThan(30000);
});

test.each([14, 42])("refreshes the insight inputs at the %i-day cutoff", async age => {
  require("../config/Schemas").ExpenseModel.findOne.mockImplementation(({ userId, expenseDate }) => {
    expect(userId).toBe("test");
    expect(expenseDate.$gt.getTime()).toBe(Date.now());
    const query = {
      sort: order => { expect(order).toEqual({ expenseDate: 1 }); return query; },
      lean: async () => rows.filter(r => r.expenseDate > expenseDate.$gt)
        .sort((a, b) => a.expenseDate - b.expenseDate)[0] || null,
    };
    return query;
  });
  rows = [row("Coffee", 120, 1), row("Older", 80, age)];
  const initial = await read();
  expect(initial.refreshAfterMs).toBe(30001);
  jest.advanceTimersByTime(30001);
  const after = await read();
  expect(after.previousData).toHaveLength(0);
  expect(after.weeklyData.reduce((sum, w) => sum + w.total, 0)).toBe(age === 42 ? 120 : 200);
  expect(fetchExpense).toHaveBeenCalledTimes(2);
});

test("an old cache entry without a deadline is rebuilt and empty history needs no timer", async () => {
  getCache.mockResolvedValueOnce({ data: rows });
  rows = [];
  expect(await read()).toMatchObject({ data: [], refreshAfterMs: null });
  expect((await read()).data).toEqual([]);
  expect(fetchExpense).toHaveBeenCalledTimes(1);
});

test("future expenses enter on time, including ties, with no early disclosure", async () => {
  rows = [row("Tea", 75, 0), row("Lunch", 50, 0), row("Tomorrow", 220, -1)];
  const first = await read();
  expect(first.data).toEqual([]);
  expect(first.weeklyData).toEqual([]);
  expect(first.refreshAfterMs).toBe(30000);
  jest.advanceTimersByTime(29999);
  expect((await read()).refreshAfterMs).toBe(1);
  expect(fetchExpense).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1);
  const current = await read();
  expect(current.data.map(r => r.expenseName).sort()).toEqual(["Lunch", "Tea"]);
  expect(current.refreshAfterMs).toBe(86400000);
  expect(fetchExpense).toHaveBeenCalledTimes(2);
});

test("the earliest of entries and exits controls the deadline", async () => {
  rows.push(row("Tea", 75, 0));
  rows[2].expenseDate = new Date(Date.now() + 5000);
  expect((await read()).refreshAfterMs).toBe(5000);
  jest.advanceTimersByTime(5000);
  const current = await read();
  expect(current.data.map(r => r.expenseName)).toEqual(["Tea", "Coffee", "Bread"]);
  expect(current.refreshAfterMs).toBe(25001);
});