"use strict";

jest.mock("../sia/config", () => ({ appTimeZone: "Asia/Kolkata" }));
jest.mock("../config/Schemas", () => ({
  ExpenseModel: { findOne: jest.fn(), updateOne: jest.fn() },
}));
jest.mock("../models/RecurringExpense", () => ({
  RecurringExpenseModel: { findOneAndUpdate: jest.fn(), find: jest.fn() },
}));
jest.mock("../utils/expenseCache", () => ({ clearUserExpenseCache: jest.fn() }));

const { recurring } = require("../Controllers/RecurringExpenses/recurring");
const { getUpcoming } = require("../Controllers/RecurringExpenses/upcoming");
const { toPublicShape } = require("../Services/RecurringServices/recurringLifecycleService");
const { ExpenseModel } = require("../config/Schemas");
const { RecurringExpenseModel: schedules } = require("../models/RecurringExpense");
const id = "1".repeat(24);
const payment = {
  _id: id, expenseName: "Rent", expenseAmount: 500, expenseCategory: "Rent",
  status: "active", nextDueDate: new Date("2027-02-01T00:00:00Z"),
};
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

test.each([
  ["2026-12-31T18:29:59.999Z", "2027-01-01"],
  ["2026-12-31T18:30:00Z", "2027-02-01"],
  ["2026-12-31T23:59:59.999Z", "2027-02-01"],
  ["2027-01-01T00:00:00Z", "2027-02-01"],
  ["2028-02-29T18:30:00Z", "2028-04-01"],
])("activation at %s seeds the next app month only on insert", async (now, expected) => {
  jest.useFakeTimers().setSystemTime(new Date(now));
  ExpenseModel.findOne.mockResolvedValue({ ...payment, expenseAmount: undefined, expenseAmountMinor: 50000, expenseDate: new Date(now) });
  schedules.findOneAndUpdate.mockResolvedValue(payment);
  const res = response();
  await recurring({ userId: id, body: { expenseId: id, isRecurring: true } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  const update = schedules.findOneAndUpdate.mock.calls[0][1];
  expect(Object.keys(update)).toEqual(["$setOnInsert"]);
  expect(update.$setOnInsert).toMatchObject({ expenseAmount: 500, expenseAmountMinor: 50000 });
  expect(update.$setOnInsert.nextDueDate).toEqual(new Date(expected + "T00:00:00Z"));
});

test("the payment label skips successive exceptions and respects the inclusive end", () => {
  const plan = { ...payment, skippedDates: ["2027-02-01", "2027-03-01"], endDate: new Date("2027-04-01") };
  expect(toPublicShape(plan)).toMatchObject({
    nextPaymentDay: "2027-04-01", nextDueDate: new Date("2027-02-01"),
  });
  expect(toPublicShape({ ...plan, endDate: new Date("2027-03-31") }).nextPaymentDay).toBeNull();
  expect(toPublicShape({ ...plan, status: "ended" }).nextPaymentDay).toBeNull();
  expect(plan.skippedDates).toHaveLength(2);
});

test("moving window reports the earliest real entry, excluding skipped and past-end payments", async () => {
  const entry = Date.parse("2027-02-01") - 92 * 86400000;
  jest.useFakeTimers().setSystemTime(entry - 1);
  schedules.find.mockReturnValue({ lean: async () => [
    { ...payment, skippedDates: ["2027-02-01"] },
    { ...payment, endDate: new Date("2027-01-31") },
    payment,
  ] });
  async function read(query = {}) {
    const res = response();
    await getUpcoming({ userId: id, query }, res);
    expect(res.status).toHaveBeenCalledWith(200);
    return res.json.mock.calls[0][0];
  }
  const empty = await read();
  expect(empty.data).toEqual([]);
  expect(empty.nextEntryAt).toBe(new Date(entry).toISOString());
  jest.setSystemTime(entry);
  const visible = await read();
  expect(visible.data).toHaveLength(1);
  expect(visible.summary.totalMinor).toBe(50000);
  expect(visible.nextEntryAt).toBe(new Date(Date.parse("2027-03-01") - 92 * 86400000).toISOString());
  expect((await read({ to: "2027-02-01" })).nextEntryAt).toBeNull();
});
