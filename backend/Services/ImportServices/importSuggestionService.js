"use strict";

const { ExpenseModel } = require("../../config/Schemas");
const MerchantCategoryRule = require("../../models/MerchantCategoryRule");
const { normalizeMerchantKey } = require("../../utils/merchantNormalization");
const { readRupees } = require("../../utils/money");
const { dayLabel } = require("../../utils/appCalendar");
const { parseCsvDate } = require("../../utils/dateParsing");
const {
  buildDuplicateSignature,
  isProbableDuplicateMatch,
} = require("../../utils/duplicateDetectionRules");
const { logEvent } = require("../../utils/logger");

function emptyResult() {
  return { duplicateCandidateExpenseId: null, suggestedCategory: null };
}

function isEligibleRow(row) {
  return (
    row != null &&
    row.expenseName != null &&
    (row.expenseAmount != null || Number.isSafeInteger(row.expenseAmountMinor)) &&
    row.expenseDate != null
  );
}

// Match saved timestamps to the same reporting day used by CSV exports.
function toCanonicalDateOnlyString(value) {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "string") {
    const parsed = parseCsvDate(value);
    if (parsed) return parsed;
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return dayLabel(date);
}

function buildSignatureFor(source) {
  return buildDuplicateSignature({
    expenseName: source.expenseName,
    expenseAmount: source.expenseAmount ?? readRupees(source, "expenseAmount"),
    expenseDate: toCanonicalDateOnlyString(source.expenseDate),
  });
}

function indexExpensesBySignatureKey(expenses) {
  const index = new Map();
  for (const expense of expenses) {
    const signature = buildSignatureFor(expense);
    if (signature.normalizedMerchant == null || signature.normalizedDate == null) continue;
    const key = `${signature.normalizedMerchant}|${signature.normalizedDate}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push({ expense, signature });
  }
  return index;
}

function pickDuplicateCandidate(matches) {
  let best = null;
  for (const { expense } of matches) {
    if (!best) {
      best = expense;
      continue;
    }
    const bestTime = best.createdAt ? new Date(best.createdAt).getTime() : 0;
    const candidateTime = expense.createdAt ? new Date(expense.createdAt).getTime() : 0;
    if (candidateTime > bestTime) {
      best = expense;
    } else if (candidateTime === bestTime && String(expense._id) > String(best._id)) {
      best = expense;
    }
  }
  return best;
}

async function enrichRowsWithSuggestions({ userId, mappedRows }) {
  if (!Array.isArray(mappedRows) || mappedRows.length === 0) {
    return [];
  }

  const results = mappedRows.map(() => emptyResult());

  const eligibleIndexes = [];
  for (let i = 0; i < mappedRows.length; i++) {
    if (isEligibleRow(mappedRows[i])) eligibleIndexes.push(i);
  }
  if (eligibleIndexes.length === 0) {
    return results;
  }

  let expenses;
  let rules;
  try {
    [expenses, rules] = await Promise.all([
      ExpenseModel.find({ userId }).lean(),
      MerchantCategoryRule.find({ userId }).lean(),
    ]);
  } catch (err) {
    logEvent({
      level: "error",
      scope: "import-suggestion-service",
      event: "suggestion_batch_fetch_failed",
      errorMessage: (err && err.message) || String(err),
    });
    return results;
  }

  try {
    const expenseSignatureIndex = indexExpensesBySignatureKey(expenses || []);

    const ruleMap = new Map();
    for (const rule of rules || []) {
      if (rule && rule.merchantKey) ruleMap.set(rule.merchantKey, rule.category);
    }

    for (const i of eligibleIndexes) {
      const row = mappedRows[i];
      const result = results[i];

      const rowSignature = buildSignatureFor(row);
      if (rowSignature.normalizedMerchant != null && rowSignature.normalizedDate != null) {
        const key = `${rowSignature.normalizedMerchant}|${rowSignature.normalizedDate}`;
        const bucket = expenseSignatureIndex.get(key);
        if (bucket && bucket.length > 0) {
          const matches = bucket.filter(({ signature }) => isProbableDuplicateMatch(rowSignature, signature));
          if (matches.length > 0) {
            const candidate = pickDuplicateCandidate(matches);
            if (candidate) result.duplicateCandidateExpenseId = String(candidate._id);
          }
        }
      }

      // Use merchant rules only when the CSV omits the category.
      const rowCategory = typeof row.expenseCategory === "string" ? row.expenseCategory.trim() : row.expenseCategory;
      if (!rowCategory) {
        const merchantKey = normalizeMerchantKey(row.expenseName);
        if (merchantKey && ruleMap.has(merchantKey)) {
          result.suggestedCategory = ruleMap.get(merchantKey);
        }
      }
    }

    return results;
  } catch (err) {
    logEvent({
      level: "error",
      scope: "import-suggestion-service",
      event: "suggestion_batch_compute_failed",
      errorMessage: (err && err.message) || String(err),
    });
    return mappedRows.map(() => emptyResult());
  }
}

module.exports = { enrichRowsWithSuggestions };
