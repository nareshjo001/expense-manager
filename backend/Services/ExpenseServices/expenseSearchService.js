"use strict";

const { dateRangeFilter } = require("../../utils/calendarDateRange");
const { ExpenseModel } = require("../../config/Schemas");
const { RecurringExpenseModel } = require("../../models/RecurringExpense");
const { recurringFilter } = require("../../utils/recurringOccurrence");
const { normalizeCategoryForGrouping } = require("../../utils/categoryNormalization");
const { buildCursorFilter, paginateResults } = require("../../utils/pagination");

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildExpenseSearchFilter(userId, { startDate, endDate, nameContains, category, minAmount, maxAmount, isRecurring } = {}, ownerIds = []) {
  const filter = {
    userId,
    expenseDate: dateRangeFilter(startDate, endDate),
  };

  if (nameContains !== undefined && nameContains !== null && nameContains !== "") {
    filter.expenseName = { $regex: escapeRegExp(nameContains), $options: "i" };
  }

  if (category !== undefined && category !== null && category !== "") {
    filter.expenseCategory = normalizeCategoryForGrouping(category);
  }

  if (minAmount !== undefined && minAmount !== null) {
    filter.expenseAmount = { ...(filter.expenseAmount || {}), $gte: minAmount };
  }
  if (maxAmount !== undefined && maxAmount !== null) {
    filter.expenseAmount = { ...(filter.expenseAmount || {}), $lte: maxAmount };
  }

  if (isRecurring !== undefined && isRecurring !== null) {
    // Keep search alternatives separate from the pagination cursor.
    filter.$and = [recurringFilter(isRecurring, ownerIds)];
  }

  return filter;
}

async function searchExpenses(userId, params, limit, cursor) {
  // Resolve the live schedule because stored flags can lag.
  const ownerIds = params?.isRecurring == null
    ? undefined
    : await RecurringExpenseModel.distinct("expenseId", { userId });
  const filter = {
    ...buildExpenseSearchFilter(userId, params, ownerIds),
    ...buildCursorFilter(cursor, "expenseDate"),
  };

  const documents = await ExpenseModel.find(filter)
    .sort({ expenseDate: -1, _id: -1 })
    .limit(limit + 1)
    .lean();

  return { ...paginateResults(documents, limit, "expenseDate"), ownerIds };
}

module.exports = { buildExpenseSearchFilter, searchExpenses, escapeRegExp };
