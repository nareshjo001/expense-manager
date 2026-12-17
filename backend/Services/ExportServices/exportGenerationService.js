"use strict";

const { ExpenseModel, IncomeModel, BudgetModel } = require("../../config/Schemas");
const { dateRangeFilter, calendarFormatter } = require("../../utils/calendarDateRange");
const { toMinorOrNull } = require("../../utils/moneyView");
const {
  EXPORT_DOMAINS,
  EXPORT_FORMATS,
  EXPORT_SCHEMA_VERSION,
  MAX_EXPORT_ROWS,
  isValidDomain,
  isValidFormat,
  isDomainFormatCombinationValid,
  csvRow,
} = require("../../utils/exportTypes");

const ERROR_CODES = Object.freeze({
  INVALID_DOMAIN: "INVALID_DOMAIN",
  INVALID_FORMAT: "INVALID_FORMAT",
  INVALID_COMBINATION: "INVALID_COMBINATION",
  TOO_MANY_ROWS: "TOO_MANY_ROWS",
});

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function formatMoneyField(rupees, storedMinor) {
  const minor = toMinorOrNull(rupees) ?? storedMinor;
  if (!Number.isSafeInteger(minor)) return "0.00";
  const digits = String(Math.abs(minor)).padStart(3, "0");
  return (minor < 0 ? "-" : "") + digits.slice(0, -2) + "." + digits.slice(-2);
}

function formatDateField(value, formatter) {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return formatter ? formatter.format(date) : date.toISOString().slice(0, 10);
}

function buildDateRangeFilter(fieldName, dateFrom, dateTo) {
  const range = dateRangeFilter(dateFrom, dateTo);
  return Object.keys(range).length > 0 ? { [fieldName]: range } : {};
}

function formatExpenseRow(doc, formatter) {
  return {
    date: formatDateField(doc.expenseDate, formatter),
    name: doc.expenseName,
    category: doc.expenseCategory,
    amount: formatMoneyField(doc.expenseAmount, doc.expenseAmountMinor),
    description: doc.expenseDescription || "",
  };
}

function formatIncomeRow(doc, formatter) {
  return {
    date: formatDateField(doc.incomeDate, formatter),
    source: doc.incomeSource,
    amount: formatMoneyField(doc.incomeAmount, doc.incomeAmountMinor),
  };
}

// Budgets store month labels and have no transaction date.
function formatBudgetRow(doc) {
  return {
    month: doc.month,
    budget: formatMoneyField(doc.budget, doc.budgetMinor),
    spent: formatMoneyField(doc.spent, doc.spentMinor),
  };
}

const DOMAIN_CONFIG = Object.freeze({
  [EXPORT_DOMAINS.EXPENSES]: {
    columns: ["date", "name", "category", "amount", "description"],
    formatRow: formatExpenseRow,
    count: (userId, dateFrom, dateTo) =>
      ExpenseModel.countDocuments({ userId, ...buildDateRangeFilter("expenseDate", dateFrom, dateTo) }),
    fetch: (userId, dateFrom, dateTo) =>
      ExpenseModel.find({ userId, ...buildDateRangeFilter("expenseDate", dateFrom, dateTo) }).lean(),
  },
  [EXPORT_DOMAINS.INCOME]: {
    columns: ["date", "source", "amount"],
    formatRow: formatIncomeRow,
    count: (userId, dateFrom, dateTo) =>
      IncomeModel.countDocuments({ userId, ...buildDateRangeFilter("incomeDate", dateFrom, dateTo) }),
    fetch: (userId, dateFrom, dateTo) =>
      IncomeModel.find({ userId, ...buildDateRangeFilter("incomeDate", dateFrom, dateTo) }).lean(),
  },
  [EXPORT_DOMAINS.BUDGETS]: {
    columns: ["month", "budget", "spent"],
    formatRow: formatBudgetRow,
    count: (userId) => BudgetModel.countDocuments({ userId }),
    fetch: (userId) => BudgetModel.find({ userId }).lean(),
  },
});

function assertValidRequest(domain, format) {
  if (!isValidDomain(domain)) {
    throw makeError(`generateExportPayload: invalid domain "${domain}".`, ERROR_CODES.INVALID_DOMAIN);
  }
  if (!isValidFormat(format)) {
    throw makeError(`generateExportPayload: invalid format "${format}".`, ERROR_CODES.INVALID_FORMAT);
  }
  if (!isDomainFormatCombinationValid(domain, format)) {
    throw makeError(
      `generateExportPayload: domain "${domain}" cannot be exported as "${format}".`,
      ERROR_CODES.INVALID_COMBINATION
    );
  }
}

// Enforce the row limit before loading any documents.
async function countExportRows({ userId, domain, dateFrom, dateTo }) {
  if (!isValidDomain(domain)) {
    throw makeError(`countExportRows: invalid domain "${domain}".`, ERROR_CODES.INVALID_DOMAIN);
  }

  if (domain === EXPORT_DOMAINS.ALL) {
    const counts = await Promise.all([
      DOMAIN_CONFIG[EXPORT_DOMAINS.EXPENSES].count(userId, dateFrom, dateTo),
      DOMAIN_CONFIG[EXPORT_DOMAINS.INCOME].count(userId, dateFrom, dateTo),
      DOMAIN_CONFIG[EXPORT_DOMAINS.BUDGETS].count(userId, dateFrom, dateTo),
    ]);
    return counts.reduce((total, count) => total + count, 0);
  }

  return DOMAIN_CONFIG[domain].count(userId, dateFrom, dateTo);
}

async function generateExportPayload({ userId, domain, format, dateFrom, dateTo, calendarTimeZone }) {
  assertValidRequest(domain, format);

  const totalRows = await countExportRows({ userId, domain, dateFrom, dateTo });
  if (totalRows > MAX_EXPORT_ROWS) {
    throw makeError(
      `generateExportPayload: row count ${totalRows} exceeds the maximum of ${MAX_EXPORT_ROWS}.`,
      ERROR_CODES.TOO_MANY_ROWS
    );
  }

  const generatedAt = new Date();
  const formatter = calendarTimeZone ? calendarFormatter(calendarTimeZone) : null;

  if (domain === EXPORT_DOMAINS.ALL) {
    const [expenseDocs, incomeDocs, budgetDocs] = await Promise.all([
      DOMAIN_CONFIG[EXPORT_DOMAINS.EXPENSES].fetch(userId, dateFrom, dateTo),
      DOMAIN_CONFIG[EXPORT_DOMAINS.INCOME].fetch(userId, dateFrom, dateTo),
      DOMAIN_CONFIG[EXPORT_DOMAINS.BUDGETS].fetch(userId, dateFrom, dateTo),
    ]);

    const data = {
      expenses: expenseDocs.map(doc => formatExpenseRow(doc, formatter)),
      income: incomeDocs.map(doc => formatIncomeRow(doc, formatter)),
      budgets: budgetDocs.map(formatBudgetRow),
    };
    const rowCount = expenseDocs.length + incomeDocs.length + budgetDocs.length;

    const content = JSON.stringify({
      meta: {
        schemaVersion: EXPORT_SCHEMA_VERSION,
        domain,
        format,
        generatedAt: generatedAt.toISOString(),
        rowCount,
      },
      data,
    });

    return { content, rowCount, contentType: "application/json" };
  }

  const config = DOMAIN_CONFIG[domain];
  const docs = await config.fetch(userId, dateFrom, dateTo);
  const rows = docs.map(doc => config.formatRow(doc, formatter));
  const rowCount = rows.length;

  if (format === EXPORT_FORMATS.JSON) {
    const content = JSON.stringify({
      meta: {
        schemaVersion: EXPORT_SCHEMA_VERSION,
        domain,
        format,
        generatedAt: generatedAt.toISOString(),
        rowCount,
      },
      data: rows,
    });
    return { content, rowCount, contentType: "application/json" };
  }

  const commentLine = `# balensia-export schema=${EXPORT_SCHEMA_VERSION} domain=${domain} format=${format} generatedAt=${generatedAt.toISOString()}\r\n`;
  const header = csvRow(config.columns);
  const body = rows.map((row) => csvRow(config.columns.map((column) => row[column]))).join("");
  const content = commentLine + header + body;

  return { content, rowCount, contentType: "text/csv" };
}

module.exports = {
  countExportRows,
  generateExportPayload,
  ERROR_CODES,
  formatMoneyField,
  formatDateField,
};
