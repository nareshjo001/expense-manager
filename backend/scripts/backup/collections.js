"use strict";

// Include both GridFS collections so receipt links resolve after recovery.
const AUTHORITATIVE_COLLECTIONS = Object.freeze([
  Object.freeze({ label: "users", collection: "users" }),
  Object.freeze({ label: "expenses", collection: "expenses" }),
  Object.freeze({ label: "incomes", collection: "incomes" }),
  Object.freeze({ label: "budget", collection: "budgets" }),
  Object.freeze({ label: "mlFeedback", collection: "mlfeedbacks" }),
  Object.freeze({ label: "RecurringExpense", collection: "recurringexpenses" }),
  Object.freeze({ label: "MerchantCategoryRule", collection: "merchantcategoryrules" }),
  Object.freeze({ label: "CategoryBudget", collection: "categorybudgets" }),
  Object.freeze({ label: "NotificationPreference", collection: "notificationpreferences" }),
  Object.freeze({ label: "AiSummaryPreference", collection: "aisummarypreferences" }),
  Object.freeze({ label: "SiaPreference", collection: "siapreferences" }),
  Object.freeze({ label: "MigrationLedger", collection: "migrationledgers" }),
  Object.freeze({ label: "Receipt", collection: "receipts" }),
  Object.freeze({ label: "ReceiptFiles", collection: "receipts.files" }),
  Object.freeze({ label: "ReceiptChunks", collection: "receipts.chunks" }),
]);

function authoritativeCollectionNames() {
  return AUTHORITATIVE_COLLECTIONS.map((entry) => entry.collection);
}

module.exports = { AUTHORITATIVE_COLLECTIONS, authoritativeCollectionNames };
