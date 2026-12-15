// Pin these boundary fixtures to the app calendar, independent of the test host.
jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
const { barchartbycategory } = require("../Controllers/BarChartControllers/barchartbycategory");
const { getCategoryBreakdown } = require("../Services/ChartServices/chart.service");

jest.mock("../config/Schemas", () => ({ UserModel: { findById: async id => ({ _id: id }) } }));
jest.mock("../Services/ChartServices/chart.service", () => ({ getCategoryBreakdown: jest.fn() }));

async function read(query) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await barchartbycategory({ userId: "test", query }, res);
  return { status: res.status.mock.calls[0][0], ...res.json.mock.calls[0][0] };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date("2026-12-31T23:59:00.000+05:30"));
  const expenses = [
    [new Date("2026-11-30T00:00:00.000+05:30"), 80], [new Date("2026-12-31T23:59:59.999+05:30"), 120],
    [new Date("2027-01-01T00:00:00.000+05:30"), 75], [new Date("2028-01-01T00:00:00.000+05:30"), 25],
  ];
  getCategoryBreakdown.mockImplementation(async ({ startDate, endDate }) => {
    const rows = expenses.filter(([date]) => date >= startDate && date <= endDate);
    return [{ category: "Food", total: rows.reduce((sum, [, n]) => sum + n, 0) }];
  });
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test("the device year is used even when server midnight differs", async () => {
  expect((await read({ year: "2027" })).data[0].total).toBe(75);
  expect(getCategoryBreakdown).toHaveBeenCalledWith(expect.objectContaining({ userId: "test", type: "total" }));
  jest.advanceTimersByTime(60000);
  expect((await read({ year: "2026" })).data[0].total).toBe(200);
});

test("legacy requests follow the app year and selected months stay fixed", async () => {
  expect((await read({})).data[0].total).toBe(200);
  jest.advanceTimersByTime(60000);
  expect((await read({})).data[0].total).toBe(75);
  expect((await read({ month: "2026-12" })).data[0].total).toBe(120);
});

test("invalid and ambiguous year requests cannot silently use the server year", async () => {
  expect((await read({ year: "2027-01" })).status).toBe(400);
  expect((await read({ year: ["2027"] })).status).toBe(400);
  expect((await read({ year: "2027", month: "2026-12" })).status).toBe(400);
  expect(getCategoryBreakdown).not.toHaveBeenCalled();
});