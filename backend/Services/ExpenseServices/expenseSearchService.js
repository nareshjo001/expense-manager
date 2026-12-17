"use strict";

const { toMinorUnits, toRupees } = require("../../utils/money");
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

  if (minAmount != null || maxAmount != null) {
    const rupees = {};
    const paise = {};
    if (minAmount != null) {
      rupees.$gte = minAmount;
      const minor = toMinorUnits(minAmount);
      paise.$gte = minor + (toRupees(minor) < minAmount ? 1 : 0);
    }
    if (maxAmount != null) {
      rupees.$lte = maxAmount;
      const minor = toMinorUnits(maxAmount);
      paise.$lte = minor - (toRupees(minor) > maxAmount ? 1 : 0);
    }
    filter.$and = [{ $or: [
      { expenseAmount: rupees },
      { expenseAmount: null, expenseAmountMinor: paise },
    ] }];
  }

  if (isRecurring !== undefined && isRecurring !== null) {
    // Keep search alternatives separate from the pagination cursor.
    filter.$and = [...(filter.$and || []), recurringFilter(isRecurring, ownerIds)];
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
