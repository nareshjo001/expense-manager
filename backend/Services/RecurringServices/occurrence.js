"use strict";

const crypto = require("node:crypto");
const { normalizeCategory, UNCATEGORIZED } = require("../../utils/categoryNormalization");
const { toRupees } = require("../../utils/money");

function buildOccurrence(recurring, amountMinor, expenseDate) {
  const id = crypto.createHash("sha256")
    .update(String(recurring._id) + ":" + recurring.nextDueDate.toISOString())
    .digest("hex");

  return {
    userId: recurring.userId,
    id,
    expenseName: recurring.expenseName,
    expenseCategory: normalizeCategory(recurring.expenseCategory) || UNCATEGORIZED,
    expenseAmount: toRupees(amountMinor),
    ...(recurring.expenseAmountMinor != null ? { expenseAmountMinor: amountMinor } : {}),
    expenseDate,
    expenseDescription: "Auto logged recurring expense",
    isRecurring: true,
    recurringDefinitionId: recurring._id,
  };
}

module.exports = { buildOccurrence };
