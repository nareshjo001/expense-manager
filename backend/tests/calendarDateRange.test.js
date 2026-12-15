"use strict";

jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
jest.mock("../config/Schemas", () => ({
  UserModel: { findById: async id => ({ _id: id }) },
  ExpenseModel: { find: jest.fn(), countDocuments: jest.fn() },
  IncomeModel: { find: jest.fn(), countDocuments: jest.fn() },
  BudgetModel: { find: jest.fn(), countDocuments: jest.fn() },
}));
jest.mock("../models/ExportRequest", () => ({ create: jest.fn(), findOne: jest.fn() }));
jest.mock("../Services/RecurringServices/recurringStateService", () => ({
  annotateRecurringState: async (_user, page) => page,
}));

const { ExpenseModel, IncomeModel, BudgetModel } = require("../config/Schemas");
const ExportRequest = require("../models/ExportRequest");
const { expenseSearchValidation } = require("../Middlewares/AuthValidation");
const { getByCustom } = require("../Controllers/GetExpenseControllers/getbycustom");
const { createExport } = require("../Controllers/Export/create");
const { generateExportPayload } = require("../Services/ExportServices/exportGenerationService");
const { getExportRequestStatus, resolveDownload } = require("../Services/ExportServices/exportRequestService");
const { parseDateRange, dateRangeFilter } = require("../utils/calendarDateRange");
const { SYNC_ROW_LIMIT } = require("../utils/exportTypes");

const userId = "64f1a2b3c4d5e6f7a8b9c0aa";
const day = "2026-12-13";
const dates = [
  "2026-12-12T18:29:59.999Z",
  "2026-12-12T18:30:00.000Z",
  "2026-12-13T00:00:00.000Z",
  "2026-12-13T10:00:00.000Z",
  "2026-12-13T18:29:59.999Z",
  "2026-12-13T18:30:00.000Z",
];

function model(modelMock, field) {
  const rows = dates.map((iso, i) => ({
    _id: String(i), userId, [field]: new Date(iso), expenseName: "row" + i, incomeSource: "row" + i,
    expenseCategory: "Food", expenseAmount: 10, incomeAmount: 10, isRecurring: true,
  }));
  function select(filter) {
    expect(filter.userId).toBe(userId);
    if (!field) return [];
    const range = filter[field];
    return rows.filter(row => row[field] >= range.$gte &&
      (range.$lt ? row[field] < range.$lt : row[field] <= range.$lte));
  }
  modelMock.countDocuments.mockImplementation(async filter => select(filter).length);
  modelMock.find.mockImplementation(filter => ({
    sort() { return this; },
    limit() { return this; },
    lean: async () => select(filter),
  }));
}

beforeEach(() => {
  jest.clearAllMocks();
  model(ExpenseModel, "expenseDate");
  model(IncomeModel, "incomeDate");
  model(BudgetModel, null);
  ExportRequest.create.mockImplementation(async doc => ({ ...doc, _id: "export" }));
});

function response() {
  return {
    status(code) { this.code = code; return this; },
    setHeader: jest.fn(),
    send(data) { this.content = data; },
    json(data) { this.body = data; },
  };
}

async function search(startDate, endDate) {
  const req = { userId, query: { startDate, endDate } };
  const res = response();
  const next = jest.fn();
  expenseSearchValidation(req, res, next);
  if (next.mock.calls.length) await getByCustom(req, res);
  return res;
}

async function runExport(dateFrom, dateTo, domain = "all", format = "json") {
  const res = response();
  await createExport({ userId, body: { dateFrom, dateTo, domain, format } }, res);
  return res;
}

test("same-day search includes midnight through the last millisecond, excluding both neighbours", async () => {
  const res = await search(day, day);
  expect(res.code).toBe(200);
  expect(res.body.data.map(row => row.expenseName).sort()).toEqual(["row1", "row2", "row3", "row4"]);
  expect(ExpenseModel.find.mock.calls[0][0].expenseDate.$lt).toEqual(new Date(dates[5]));
});

test("combined JSON uses the same window and local dates for both counts and downloads", async () => {
  const res = await runExport(day, day);
  expect(res.code).toBe(200);
  const { data, meta } = JSON.parse(res.content);
  expect(meta.rowCount).toBe(8);
  expect(data.expenses.map(row => row.name)).toEqual(["row1", "row2", "row3", "row4"]);
  expect(data.income.map(row => row.source)).toEqual(["row1", "row2", "row3", "row4"]);
  expect([...data.income, ...data.expenses].every(row => row.date === day)).toBe(true);
  for (const store of [ExpenseModel, IncomeModel]) {
    expect(store.countDocuments.mock.calls[0][0]).toEqual(store.find.mock.calls[0][0]);
  }
  expect(BudgetModel.find).toHaveBeenCalledWith({ userId });
});

test("queued CSV preserves the same dates when generated later", async () => {
  IncomeModel.countDocuments.mockResolvedValueOnce(SYNC_ROW_LIMIT);
  const res = await runExport(day, day, "income", "csv");
  expect(res.code).toBe(202);
  const saved = ExportRequest.create.mock.calls[0][0];
  const { content, rowCount } = await generateExportPayload(saved);
  expect(rowCount).toBe(4);
  expect(content).toContain(day + ",row1,");
  expect(content).toContain(day + ",row4,");
  expect(content).not.toContain("row5");
});

test.each([
  ["2026-12-01", "2026-12-31", "2026-12-31T18:30:00.000Z"],
  ["2024-02-29", "2024-02-29", "2024-02-29T18:30:00.000Z"],
])("search and exports stop at the next local midnight for %s to %s", async (start, end, until) => {
  expect((await search(start, end)).code).toBe(200);
  expect((await runExport(start, end, "expenses")).code).toBe(200);
  const [searchCall, exportCall] = ExpenseModel.find.mock.calls;
  expect(searchCall[0].expenseDate.$lt).toEqual(new Date(until));
  expect(searchCall[0].expenseDate).toEqual(exportCall[0].expenseDate);
});

test("history and regenerated downloads retain the selected date labels", async () => {
  const res = await runExport(day, day, "expenses", "csv");
  const saved = { ...ExportRequest.create.mock.calls[0][0], _id: "export" };
  ExportRequest.findOne.mockReturnValue({ lean: async () => saved });
  const history = await getExportRequestStatus({ userId, id: saved._id });
  expect(history).toMatchObject({ dateFrom: day, dateTo: day });
  const file = await resolveDownload({ userId, token: saved.downloadToken });
  expect(file.content.split("\r\n").slice(1)).toEqual(res.content.split("\r\n").slice(1));
  expect(file.content).toContain(day + ",row1,");
});

test.each([
  ["2026-03-08", "2026-03-08T05:00:00Z", "2026-03-09T04:00:00Z"],
  ["2026-11-01", "2026-11-01T04:00:00Z", "2026-11-02T05:00:00Z"],
])("the day length follows local clock changes on %s", (input, from, until) => {
  const { dateFrom, dateTo } = parseDateRange(input, input, "America/New_York");
  expect(dateRangeFilter(dateFrom, dateTo)).toEqual({ $gte: new Date(from), $lt: new Date(until) });
});

test("explicit instants retain inclusive millisecond precision", async () => {
  const at = dates[3];
  const result = await search(at, at);
  expect(result.body.data.map(row => row.expenseName)).toEqual(["row3"]);
  const res = await runExport(at, at, "expenses");
  expect(JSON.parse(res.content).data.map(row => row.name)).toEqual(["row3"]);
});

test("impossible dates and reversed ranges are rejected before querying transactions", async () => {
  for (const [start, end] of [["2026-02-30", "2026-03-05"], ["2026-01-02", "2026-01-01"]]) {
    expect((await search(start, end)).code).toBe(400);
    expect((await runExport(start, end)).code).toBe(400);
  }
  expect(ExpenseModel.find).not.toHaveBeenCalled();
  expect(ExpenseModel.countDocuments).not.toHaveBeenCalled();
});
