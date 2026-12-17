"use strict";

const ImportSession = require("../../models/ImportSession");
const { ExpenseModel } = require("../../config/Schemas");
const { reserve, abandon, synchronizeAfterMutation } = require("../syncRecoveryService");
const { clearUserExpenseCache } = require("../../utils/expenseCache");
const { evaluateImportRow } = require("./importMappingService");
const {
  IMPORT_SESSION_STATUSES,
  IMPORT_ROW_DECISIONS,
} = require("../../utils/importTypes");

const ERROR_CODES = Object.freeze({
  NOT_FOUND: "NOT_FOUND",
  ALREADY_COMMITTING: "ALREADY_COMMITTING",
  SESSION_EXPIRED: "SESSION_EXPIRED",
});

function makeError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

// Stable row IDs make retries safe after partial imports.
function rowIdempotencyKey(sessionId, rowIndex) {
  return `import:${sessionId}:${rowIndex}`;
}

function toIdString(value) {
  if (value === null || value === undefined) return null;
  return String(value);
}

function rowSafeShape(row) {
  return {
    rowIndex: row.rowIndex,
    mapped: {
      expenseName: row.mapped ? row.mapped.expenseName : null,
      expenseAmount: row.mapped ? row.mapped.expenseAmount : null,
      expenseDate: row.mapped ? row.mapped.expenseDate : null,
      expenseCategory: row.mapped ? row.mapped.expenseCategory : null,
    },
    decision: row.decision,
    committedExpenseId: toIdString(row.committedExpenseId),
    validationErrors: evaluateImportRow(row).validationErrors,
  };
}

function sessionSafeShape(session) {
  return {
    id: toIdString(session._id),
    status: session.status,
    committedAt: session.committedAt || null,
    committedCount: session.committedCount || 0,
    skippedCount: session.skippedCount || 0,
    rows: (session.rows || []).map(rowSafeShape),
  };
}

async function commitImportSession({ userId, sessionId }) {
  // Only one caller can claim a preview.
  const session = await ImportSession.findOneAndUpdate(
    { _id: sessionId, userId, status: IMPORT_SESSION_STATUSES.PREVIEWING },
    { $set: { status: IMPORT_SESSION_STATUSES.COMMITTING } },
    { returnDocument: "after" }
  );

  if (!session) {
    const existing = await ImportSession.findOne({ _id: sessionId, userId });
    if (!existing) {
      throw makeError(ERROR_CODES.NOT_FOUND, "Import session not found.");
    }

    if (existing.status === IMPORT_SESSION_STATUSES.COMMITTED) {
      return sessionSafeShape(existing);
    }
    if (existing.status === IMPORT_SESSION_STATUSES.COMMITTING) {
      throw makeError(ERROR_CODES.ALREADY_COMMITTING, "This import session is already being committed.");
    }
    if (existing.status === IMPORT_SESSION_STATUSES.EXPIRED) {
      throw makeError(ERROR_CODES.SESSION_EXPIRED, "This import session has expired.");
    }

    if (existing.status === IMPORT_SESSION_STATUSES.PREVIEWING) {
      throw makeError(ERROR_CODES.ALREADY_COMMITTING, "Another import attempt just ended. Please retry.");
    }
    throw new Error(`Unexpected import session status "${existing.status}" after a failed CAS.`);
  }

  let syncOptions;
  let committedCount = 0;
  try {
    const sessionIdStr = toIdString(session._id);
    const rows = session.rows || [];

    const eligibleEntries = [];
    for (const row of rows) {
      if (row.decision !== IMPORT_ROW_DECISIONS.ACCEPT) continue;
      const evaluation = evaluateImportRow(row);
      if (evaluation.validationErrors.length === 0) {
        row.mapped.expenseCategory = evaluation.normalizedCategory;
        eligibleEntries.push({ row, ...evaluation });
      }
    }

    // Reserve once for the entire nonempty batch.
    const budgetDates = eligibleEntries.map((entry) => entry.expenseDate);
    const reserved = await reserve({ userId: session.userId, budgetDates, reserveReport: true });
    const tokens = {
      userId: session.userId,
      budgetTokens: reserved.budgetReservations.map((r) => r.token),
      reportToken: reserved.reportReservation && reserved.reportReservation.token,
    };
    if (eligibleEntries.length === 0) {
      await abandon(tokens).catch(() => {});
    } else {
      syncOptions = { ...tokens, budgetDates };
    }

    for (const entry of eligibleEntries) {
      const { row, expenseName, normalizedCategory, expenseAmount, expenseDate } = entry;
      const idempotencyKey = rowIdempotencyKey(sessionIdStr, row.rowIndex);

      const newExpense = new ExpenseModel({
        userId,
        id: idempotencyKey,
        expenseName,
        expenseCategory: normalizedCategory,
        expenseAmount,
        expenseDate,
        expenseDescription: "",
      });

      try {
        await newExpense.save();
        row.committedExpenseId = newExpense._id;
        committedCount += 1;
      } catch (saveErr) {
        if (saveErr && saveErr.code === 11000) {
          const existingExpense = await ExpenseModel.findOne({ userId, id: idempotencyKey }).lean();
          if (existingExpense) {
            row.committedExpenseId = existingExpense._id;
            committedCount += 1;
            continue;
          }
        }
        throw saveErr;
      }
    }

    session.status = IMPORT_SESSION_STATUSES.COMMITTED;
    session.committedAt = new Date();
    session.committedCount = committedCount;
    session.skippedCount = rows.length - committedCount;
    session.$where = { userId: session.userId, status: IMPORT_SESSION_STATUSES.COMMITTING };
    await session.save();
  } catch (err) {
    // A failed save may have committed before its reply was lost.
    try {
      const changes = { status: IMPORT_SESSION_STATUSES.PREVIEWING };
      if (committedCount > 0) {
        session.rows.forEach((row, index) => {
          if (row.committedExpenseId) {
            changes[`rows.${index}.committedExpenseId`] = row.committedExpenseId;
            changes[`rows.${index}.mapped.expenseCategory`] = row.mapped.expenseCategory;
          }
        });
      }
      await ImportSession.findOneAndUpdate(
        { _id: sessionId, userId, status: IMPORT_SESSION_STATUSES.COMMITTING },
        { $set: changes }
      );
    } catch {
      console.error("Import session recovery failed.");
    }

    if (syncOptions) {
      await synchronizeAfterMutation(syncOptions).catch(() => {});
      await clearUserExpenseCache(userId).catch(() => {});
    }
    throw err;
  }

  // A sync failure must not reopen a committed import.
  if (syncOptions) {
    try {
      await clearUserExpenseCache(userId);
    } finally {
      await synchronizeAfterMutation(syncOptions);
    }
  }
  return sessionSafeShape(session);
}

module.exports = {
  commitImportSession,
  ERROR_CODES,
};
