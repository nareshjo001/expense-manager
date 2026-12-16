"use strict";

const { AUTHORITATIVE_COLLECTIONS, authoritativeCollectionNames } = require("../scripts/backup/collections");

const expected = {
  users: "users",
  expenses: "expenses",
  incomes: "incomes",
  budget: "budgets",
  mlFeedback: "mlfeedbacks",
  RecurringExpense: "recurringexpenses",
  MerchantCategoryRule: "merchantcategoryrules",
  CategoryBudget: "categorybudgets",
  NotificationPreference: "notificationpreferences",
  AiSummaryPreference: "aisummarypreferences",
  SiaPreference: "siapreferences",
  MigrationLedger: "migrationledgers",
  Receipt: "receipts",
  ReceiptFiles: "receipts.files",
  ReceiptChunks: "receipts.chunks",
};

test("includes all durable records exactly once", () => {
  expect(AUTHORITATIVE_COLLECTIONS).toHaveLength(Object.keys(expected).length);
  expect(new Set(authoritativeCollectionNames()).size).toBe(Object.keys(expected).length);
});

test("maps each label to its MongoDB collection", () => {
  expect(Object.fromEntries(AUTHORITATIVE_COLLECTIONS.map(c => [c.label, c.collection]))).toEqual(expected);
});

test("keeps the collection list immutable", () => {
  expect(Object.isFrozen(AUTHORITATIVE_COLLECTIONS)).toBe(true);
  expect(AUTHORITATIVE_COLLECTIONS.every(Object.isFrozen)).toBe(true);
});

test("includes both receipt bucket collections and excludes transient records", () => {
  expect(authoritativeCollectionNames().sort()).toEqual(Object.values(expected).sort());
});

test("matches the registered models and the receipt bucket", () => {
  const pluralize = require("mongoose").pluralize();
  const schemas = require("../config/Schemas");
  expect(Object.values(schemas).filter(m => m?.collection).map(m => m.collection.name))
    .toEqual(expect.arrayContaining(["users", "expenses", "incomes", "budgets", "mlfeedbacks"]));
  for (const name of ["RecurringExpense", "MerchantCategoryRule", "CategoryBudget", "NotificationPreference",
    "AiSummaryPreference", "SiaPreference", "MigrationLedger", "Receipt"]) {
    const exported = require("../models/" + name);
    const model = exported[name + "Model"] || exported;
    expect(model.collection.name).toBe(expected[name]);
    expect(pluralize(model.modelName)).toBe(expected[name]);
  }
  expect([expected.ReceiptFiles, expected.ReceiptChunks]).toEqual(["receipts.files", "receipts.chunks"]);
});
