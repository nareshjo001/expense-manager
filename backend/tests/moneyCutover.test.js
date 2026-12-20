"use strict";

// Run real Mongoose middleware with the collection boundary stubbed.
const { Types } = require("mongoose");
const { ExpenseModel, BudgetModel, IncomeModel } = require("../config/Schemas");
const { RecurringExpenseModel } = require("../models/RecurringExpense");
const { validateEnv } = require("../config/env");
const { moneyResponse } = require("../utils/moneyView");
const { verifyAll, verifyRemoval } = require("../scripts/verifyMoneyMinorFields");

const original = process.env;
const userId = new Types.ObjectId();
const expense = {
  userId, id: "tea", expenseName: "Tea", expenseCategory: "Food", expenseDate: new Date(),
};

beforeEach(() => {
  process.env = { ...original, MONEY_MINOR_DUAL_WRITE_ENABLED: "false", MONEY_MINOR_ONLY_ENABLED: "true" };
});

afterEach(() => {
  process.env = original;
  jest.restoreAllMocks();
});

test("rejects ambiguous or malformed activation", () => {
  const env = {
    MONGO_CONN: "mongodb://localhost/mock", JWT_SECRET: "a".repeat(40),
    REFRESH_TOKEN_SECRET: "b".repeat(40), MONEY_MINOR_ONLY_ENABLED: "true",
  };
  expect(() => validateEnv(env)).not.toThrow();
  expect(() => validateEnv({ ...env, MONEY_MINOR_DUAL_WRITE_ENABLED: "true" })).toThrow(/MONEY_MINOR_ONLY/);
  expect(() => validateEnv({ ...env, MONEY_MINOR_ONLY_ENABLED: "yes" })).toThrow(/MONEY_MINOR_ONLY/);
});

test("stores only paise and preserves both API amounts without changing the saved record", async () => {
  const insert = jest.spyOn(ExpenseModel.collection, "insertOne").mockResolvedValue({ acknowledged: true });
  const doc = await new ExpenseModel({ ...expense, expenseAmount: 49.995 }).save();
  expect(insert.mock.calls[0][0].expenseAmountMinor).toBe(5000);
  expect(insert.mock.calls[0][0]).not.toHaveProperty("expenseAmount");
  expect(moneyResponse(doc, ["expenseAmount"])).toMatchObject({ expenseAmount: 50, expenseAmountMinor: 5000 });
  expect(doc.toObject()).not.toHaveProperty("expenseAmount");
});

test("accepts signed CSV refunds and enforces positive manual expenses", async () => {
  const credit = new ExpenseModel({ ...expense, id: "import:session:1", expenseAmount: -1.005 });
  await credit.validate();
  expect(credit.expenseAmountMinor).toBe(-101);
  await expect(new ExpenseModel({ ...expense, expenseAmount: -1 }).validate()).rejects.toThrow();
});

test("rejects conflicting values, unsafe conversions and fractional paise", async () => {
  for (const fields of [
    { expenseAmount: 1, expenseAmountMinor: 101 }, { expenseAmount: 1e20 }, { expenseAmountMinor: 1.5 },
  ]) {
    await expect(new ExpenseModel({ ...expense, ...fields }).validate()).rejects.toThrow();
  }
});

test("changes an existing amount without reusing its previous paise value", async () => {
  const doc = ExpenseModel.hydrate({ ...expense, expenseAmountMinor: 5000 });
  doc.expenseAmount = 32.15;
  await doc.validate();
  expect(doc.expenseAmountMinor).toBe(3215);
  expect(doc.expenseAmount).toBeUndefined();
});

test("converts bare, explicit and multi updates without losing siblings", async () => {
  const one = jest.spyOn(IncomeModel.collection, "updateOne").mockResolvedValue({ acknowledged: true });
  await IncomeModel.updateOne({ userId }, { incomeAmount: 42.01 });
  expect(one.mock.calls[0][1].$set.incomeAmountMinor).toBe(4201);
  expect(one.mock.calls[0][1].$set).not.toHaveProperty("incomeAmount");
  const many = jest.spyOn(BudgetModel.collection, "updateMany").mockResolvedValue({ acknowledged: true });
  await BudgetModel.updateMany({ userId }, { $set: { budget: 5, spent: 0, syncRevision: 7 } });
  const fields = many.mock.calls[0][1].$set;
  expect(fields).toMatchObject({ budgetMinor: 500, spentMinor: 0, syncRevision: 7 });
  expect(fields).not.toHaveProperty("budget");
  expect(fields).not.toHaveProperty("spent");
});

test("initializes spent only on a new budget while recalculation is pending", async () => {
  const write = jest.spyOn(BudgetModel.collection, "findOneAndUpdate").mockResolvedValue(null);
  await BudgetModel.findOneAndUpdate({ userId, month: "Dec 2026" }, { $set: { budget: 700 } }, { upsert: true });
  const update = write.mock.calls[0][1];
  expect(update.$set.budgetMinor).toBe(70000);
  expect(update.$setOnInsert.spentMinor).toBe(0);
  expect(update.$set).not.toHaveProperty("spentMinor");
});

test("keeps recurring amount insert-only so retries cannot reset an edited schedule", async () => {
  const write = jest.spyOn(RecurringExpenseModel.collection, "findOneAndUpdate").mockResolvedValue(null);
  await RecurringExpenseModel.findOneAndUpdate({ userId, expenseId: new Types.ObjectId() }, {
    $setOnInsert: { expenseName: "Tea", expenseAmount: 10.01, expenseAmountMinor: 1001 },
  }, { upsert: true });
  const update = write.mock.calls[0][1];
  expect(update.$setOnInsert).toMatchObject({ expenseName: "Tea", expenseAmountMinor: 1001 });
  expect(update.$setOnInsert).not.toHaveProperty("expenseAmount");
  expect(update.$set).not.toHaveProperty("expenseAmountMinor");
});

test("blocks unconverted operators and amounts implicit in upsert filters", async () => {
  const write = jest.spyOn(ExpenseModel.collection, "updateOne").mockResolvedValue({ acknowledged: true });
  for (const update of [{ $unset: { expenseAmountMinor: 1 } }, { $inc: { expenseAmount: 1 } },
    { $rename: { expenseName: "expenseAmount" } }, { $set: { expenseAmount: 1, expenseAmountMinor: 99 } }]) {
    await expect(ExpenseModel.updateOne({ userId }, update).exec()).rejects.toThrow();
  }
  await expect(ExpenseModel.updateOne({ userId, expenseAmount: 5 }, { $set: { expenseAmount: 5 } },
    { upsert: true }).exec()).rejects.toThrow(/identity/);
  expect(write).not.toHaveBeenCalled();
});

test("blocks alternate writers that skip the application's save and update hooks", async () => {
  await expect(ExpenseModel.insertMany([expense])).rejects.toThrow(/atomic money update/);
  await expect(ExpenseModel.bulkWrite([{ insertOne: { document: expense } }])).rejects.toThrow(/atomic money update/);
  await expect(ExpenseModel.replaceOne({ userId }, expense).exec()).rejects.toThrow(/atomic money update/);
});

test("dual writing remains unchanged with the new option absent", async () => {
  delete process.env.MONEY_MINOR_ONLY_ENABLED;
  process.env.MONEY_MINOR_DUAL_WRITE_ENABLED = "true";
  const insert = jest.spyOn(ExpenseModel.collection, "insertOne").mockResolvedValue({ acknowledged: true });
  await new ExpenseModel({ ...expense, expenseAmount: 42.01 }).save();
  expect(insert.mock.calls[0][0]).toMatchObject({ expenseAmount: 42.01, expenseAmountMinor: 4201 });
});

test("post-removal proof rejects missing rows, legacy keys and an empty scan", async () => {
  const rows = [{ expenseAmountMinor: 500 }, { expenseAmountMinor: 50 }];
  const db = { collection: name => ({ find: () => name === "expenses" ? rows : [] }) };
  const before = await verifyAll(db);
  await expect(verifyRemoval(db, before)).resolves.toMatchObject({ clean: true, totalChecked: 2 });
  rows.pop();
  await expect(verifyRemoval(db, before)).rejects.toThrow();
  rows[0].expenseAmount = 5;
  await expect(verifyRemoval(db)).rejects.toThrow();
  rows.pop();
  await expect(verifyRemoval(db)).rejects.toThrow();
});
