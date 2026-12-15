process.env.APP_TIME_ZONE = "Asia/Kolkata";
const { getcomparisonforpie } = require("../Controllers/PieChartControllers/getcomparisonforpie");
const { getBudgetComparison } = require("../Services/ChartServices/chart.service");
const { getCache, setCache } = require("../utils/expenseCache");

jest.mock("../config/Schemas", () => ({ UserModel: { findById: async id => ({ _id: id }) } }));
jest.mock("../Services/ChartServices/chart.service", () => ({ getBudgetComparison: jest.fn() }));
jest.mock("../utils/expenseCache", () => ({ getCache: jest.fn(), setCache: jest.fn() }));

async function read(query = {}) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await getcomparisonforpie({ userId: "test", query }, res);
  return { status: res.status.mock.calls[0][0], ...res.json.mock.calls[0][0] };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-31T23:59:00+05:30"));
  const cache = new Map();
  getCache.mockImplementation(async key => cache.get(key));
  setCache.mockImplementation(async (key, data) => cache.set(key, data));
  getBudgetComparison.mockImplementation(async ({ monthKey }) => {
    if (monthKey === "Dec 2026") return { remaining: 300, spent: 200 };
    if (monthKey === "Jan 2027") return { remaining: 725, spent: 75 };
    return null;
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test("the device can reach January before the application without reusing December", async () => {
  expect((await read()).data[1].total).toBe(200);
  expect((await read({ month: "2027-01" })).data).toEqual([
    { category: "Remaining", total: 725 }, { category: "Spent", total: 75 },
  ]);
  expect((await read()).data[1].total).toBe(200);
  jest.advanceTimersByTime(60000);
  expect((await read()).data[1].total).toBe(75);
  expect((await read({ month: "2026-12" })).data[1].total).toBe(200);
  expect(getBudgetComparison).toHaveBeenCalledTimes(2);
});

test("legacy requests still follow application midnight", async () => {
  expect((await read()).data[1].total).toBe(200);
  jest.advanceTimersByTime(60000);
  expect((await read()).data[1].total).toBe(75);
});

test("a missing budget keeps the zero response uncached", async () => {
  expect((await read({ month: "2027-02" })).data).toEqual([
    { category: "Budget", total: 0 }, { category: "Spent", total: 0 },
  ]);
  expect(setCache).not.toHaveBeenCalled();
});

test("a malformed month cannot fall back to the previous budget", async () => {
  expect((await read({ month: "2027-13" })).status).toBe(400);
  expect((await read({ month: ["2027-01"] })).status).toBe(400);
  expect(getCache).not.toHaveBeenCalled();
});