"use strict";

jest.mock("mongoose", () => ({
  Types: jest.requireActual("mongoose").Types,
  connection: { readyState: 1 },
}));
jest.mock("../config/Schemas", () => ({
  UserModel: { findById: async (id) => ({ _id: id }) },
  ExpenseModel: { findOne: jest.fn(), findOneAndUpdate: jest.fn(), aggregate: jest.fn() },
}));
jest.mock("../models/PendingSync", () => ({ findOneAndUpdate: async () => ({ revision: 1 }) }));
jest.mock("../Services/BudgetServices/budget.service", () => ({
  recalculateBudget: jest.fn(),
  getMonthAnchor: (date) => new Date(date.getFullYear(), date.getMonth(), 1),
}));
jest.mock("../Services/reportService", () => ({ refreshReport: jest.fn() }));
jest.mock("../utils/expenseCache", () => ({ clearUserExpenseCache: jest.fn() }));
jest.mock("../Services/RecurringServices/recurringStateService", () => ({
  annotateRecurringState: async (_user, expense) => expense,
}));
jest.mock("../models/CategoryBudget", () => ({
  CategoryBudgetModel: { find: jest.fn(), updateOne: jest.fn() },
}));
jest.mock("../models/Notification", () => ({
  create: jest.fn(async (doc) => ({ ...doc, _id: "alert" })),
  updateOne: jest.fn(),
}));
jest.mock("../Services/NotificationServices/notificationPreferenceService", () => ({
  resolveSendPolicy: jest.fn(),
}));
jest.mock("../models/DeviceToken", () => ({ find: async () => [{ platform: "web", token: "test" }] }));
jest.mock("../config/firebaseAdmin", () => ({
  isFirebaseAvailable: () => true,
  getAdmin: jest.fn(),
}));

const { editexpense } = require("../Controllers/ExpenseControllers/editExpense");
const { ExpenseModel } = require("../config/Schemas");
const { CategoryBudgetModel } = require("../models/CategoryBudget");
const { recalculateBudget } = require("../Services/BudgetServices/budget.service");
const { resolveSendPolicy } = require("../Services/NotificationServices/notificationPreferenceService");
const Notification = require("../models/Notification");
const { getAdmin } = require("../config/firebaseAdmin");

const userId = "64b000000000000000000001";
const editID = "64b000000000000000000002";
const send = jest.fn();

async function edit(body, expenseDate = new Date(2026, 8, 10)) {
  const prior = { expenseCategory: "Transport", expenseAmount: 100, expenseDate };
  // Simulate an edit between the initial read and the write.
  ExpenseModel.findOne.mockResolvedValue({ ...prior, expenseCategory: "Food", expenseDate: new Date(2026, 7, 10) });
  let saved;
  ExpenseModel.findOneAndUpdate.mockImplementation(async (_filter, update) => {
    saved = { ...prior, ...update.$set };
    return { ...prior, toObject: () => prior };
  });
  ExpenseModel.aggregate.mockImplementation(async () => [
    { _id: "Food", total: 850 + (saved.expenseCategory === "Food" ? saved.expenseAmount : 0) },
  ]);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  await editexpense({ userId, query: { editID }, body }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({
    success: true,
    derivedData: expect.objectContaining({ status: "synchronized" }),
  }));
  return saved;
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers().setSystemTime(new Date(2026, 8, 20, 12));
  const food = { _id: "food", category: "Food", amountMinor: 100000, lastAlertLevel: 0 };
  CategoryBudgetModel.find.mockReturnValue({ select: () => ({ lean: async () => [food] }) });
  CategoryBudgetModel.updateOne.mockResolvedValue({ modifiedCount: 1 });
  resolveSendPolicy.mockResolvedValue({ enabled: true, quiet: false, preview: "detailed" });
  getAdmin.mockReturnValue({ messaging: () => ({ send }) });
});

afterEach(() => jest.useRealTimers());

test("moving only the category from Transport to Food crosses 85% to 95% and sends one alert", async () => {
  const saved = await edit({ expenseCategory: " food " });
  expect(saved).toEqual({ expenseCategory: "Food", expenseAmount: 100, expenseDate: new Date(2026, 8, 10) });
  expect(recalculateBudget).not.toHaveBeenCalled();
  expect(CategoryBudgetModel.find).toHaveBeenCalledWith({ userId, month: "2026-09" });
  expect(Notification.create).toHaveBeenCalledTimes(1);
  expect(resolveSendPolicy).toHaveBeenCalledWith(userId, "category-budget-alert");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0].data).toMatchObject({
    tag: "category-budget-alert",
    title: "Budget alert: Food",
    body: expect.stringContaining("95%"),
  });
});

test("a disabled push preference still suppresses delivery after a category edit", async () => {
  resolveSendPolicy.mockResolvedValue({ enabled: false });
  await edit({ expenseCategory: "Food" });
  expect(Notification.updateOne).toHaveBeenCalledWith({ _id: "alert" }, { pushStatus: "suppressed" });
  expect(send).not.toHaveBeenCalled();
});

test.each([
  ["same normalized category", { expenseCategory: " transport " }, new Date(2026, 8, 10)],
  ["description only", { expenseDescription: "note" }, new Date(2026, 8, 10)],
  ["historical month", { expenseCategory: "Food" }, new Date(2026, 7, 10)],
])("%s skips alert queries and overall budget recalculation", async (_scenario, body, date) => {
  await edit(body, date);
  expect(CategoryBudgetModel.find).not.toHaveBeenCalled();
  expect(recalculateBudget).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});

test("a combined amount and category edit checks the month once and recalculates the overall budget", async () => {
  await edit({ expenseCategory: "Food", expenseAmount: 110 });
  expect(recalculateBudget).toHaveBeenCalledTimes(1);
  expect(CategoryBudgetModel.find).toHaveBeenCalledTimes(1);
  expect(send).toHaveBeenCalledTimes(1);
});
