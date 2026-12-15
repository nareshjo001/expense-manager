"use strict";

const { normalizeExpenseAmount } = require("../../utils/money");
const { sanitizeCsvCell } = require("../../utils/csvStreamParser");
const { normalizeCategory } = require("../../utils/categoryNormalization");
const { parseCsvDate } = require("../../utils/dateParsing");
const {
  IMPORT_TARGET_FIELDS,
  IMPORT_ROW_ERROR_CODES,
} = require("../../utils/importTypes");

const FIELD_ALIASES = Object.freeze({
  [IMPORT_TARGET_FIELDS.DATE]: ["date", "transaction date", "posted date"],
  [IMPORT_TARGET_FIELDS.AMOUNT]: ["amount", "transaction amount", "price", "cost"],
  [IMPORT_TARGET_FIELDS.MERCHANT]: ["merchant", "description", "payee", "vendor", "name"],
  [IMPORT_TARGET_FIELDS.CATEGORY]: ["category", "expensecategory"],
});

function normalizeHeader(header) {
  return String(header == null ? "" : header).trim().toLowerCase();
}

function suggestColumnMapping({ headerRow }) {
  const normalized = (headerRow || []).map(normalizeHeader);
  const suggestion = {};

  for (const targetField of Object.values(IMPORT_TARGET_FIELDS)) {
    const aliases = FIELD_ALIASES[targetField];
    let match = null;
    for (const alias of aliases) {
      const idx = normalized.indexOf(alias);
      if (idx !== -1) {
        match = headerRow[idx];
        break;
      }
    }
    suggestion[targetField] = match;
  }

  return suggestion;
}

function readCell({ headerRow, rawRow, mappedHeader }) {
  if (!mappedHeader) return "";
  const index = headerRow.indexOf(mappedHeader);
  if (index === -1 || index >= rawRow.length) return "";
  const raw = rawRow[index];
  return sanitizeCsvCell(String(raw == null ? "" : raw).trim());
}

function mapAndValidateRow({ headerRow, rawRow, columnMapping }) {
  const validationErrors = [];
  const mapping = columnMapping || {};

  const merchantCell = readCell({ headerRow, rawRow, mappedHeader: mapping[IMPORT_TARGET_FIELDS.MERCHANT] });
  const dateCell = readCell({ headerRow, rawRow, mappedHeader: mapping[IMPORT_TARGET_FIELDS.DATE] });
  const amountCell = readCell({ headerRow, rawRow, mappedHeader: mapping[IMPORT_TARGET_FIELDS.AMOUNT] });
  const categoryCell = readCell({ headerRow, rawRow, mappedHeader: mapping[IMPORT_TARGET_FIELDS.CATEGORY] });

  let expenseName;
  if (merchantCell === "") {
    validationErrors.push(IMPORT_ROW_ERROR_CODES.MISSING_MERCHANT);
    expenseName = null;
  } else {
    expenseName = merchantCell;
  }

  // Keep the original date cell for preview.
  let expenseDate;
  if (dateCell === "") {
    validationErrors.push(IMPORT_ROW_ERROR_CODES.MISSING_DATE);
    expenseDate = null;
  } else {
    const parsedDate = parseCsvDate(dateCell);
    if (!parsedDate) {
      validationErrors.push(IMPORT_ROW_ERROR_CODES.INVALID_DATE);
      expenseDate = null;
    } else {
      expenseDate = parsedDate;
    }
  }

  let expenseAmount;
  if (amountCell === "") {
    validationErrors.push(IMPORT_ROW_ERROR_CODES.MISSING_AMOUNT);
    expenseAmount = null;
  } else {
    let unwrapped = amountCell;
    if (unwrapped.length >= 2 && unwrapped[0] === '"' && unwrapped[unwrapped.length - 1] === '"') {
      unwrapped = unwrapped.slice(1, -1).replace(/""/g, '"');
    }
    if (unwrapped[0] === "'") {
      unwrapped = unwrapped.slice(1);
    }
    const cleaned = unwrapped.replace(/\$/g, "").replace(/,/g, "").trim();
    const parsedAmount = normalizeExpenseAmount(cleaned, { signed: true });
    if (!Number.isFinite(parsedAmount)) {
      validationErrors.push(IMPORT_ROW_ERROR_CODES.INVALID_AMOUNT);
      expenseAmount = null;
    } else {
      expenseAmount = parsedAmount;
    }
  }

  const expenseCategory = categoryCell === "" ? null : categoryCell;

  return {
    mapped: { expenseName, expenseAmount, expenseDate, expenseCategory },
    validationErrors,
  };
}

function evaluateImportRow(row, categoryOverride) {
  const mapped = row.mapped || {};
  const normalizedCategory = categoryOverride === undefined
    ? normalizeCategory(mapped.expenseCategory) || normalizeCategory(row.suggestedCategory)
    : normalizeCategory(categoryOverride);
  const expenseName = typeof mapped.expenseName === "string" ? mapped.expenseName.trim() : "";
  const expenseAmount = Number.isFinite(mapped.expenseAmount)
    ? normalizeExpenseAmount(mapped.expenseAmount, { signed: true }) : null;
  const date = parseCsvDate(mapped.expenseDate);
  const codes = IMPORT_ROW_ERROR_CODES;
  const errors = new Set(row.validationErrors || []);
  // Allow category corrections without hiding other row errors.
  errors.delete(codes.MISSING_CATEGORY);
  if (!normalizedCategory) errors.add(codes.MISSING_CATEGORY);
  if (!expenseName) errors.add(codes.MISSING_MERCHANT);
  if (!Number.isFinite(expenseAmount) && !errors.has(codes.MISSING_AMOUNT) && !errors.has(codes.INVALID_AMOUNT)) {
    errors.add(mapped.expenseAmount == null ? codes.MISSING_AMOUNT : codes.INVALID_AMOUNT);
  }
  if (!date && !errors.has(codes.MISSING_DATE) && !errors.has(codes.INVALID_DATE)) {
    errors.add(mapped.expenseDate ? codes.INVALID_DATE : codes.MISSING_DATE);
  }
  return {
    normalizedCategory, expenseName, expenseAmount,
    expenseDate: date ? new Date(date) : null,
    validationErrors: [...errors],
  };
}

module.exports = {
  evaluateImportRow,
  suggestColumnMapping,
  mapAndValidateRow,
};
