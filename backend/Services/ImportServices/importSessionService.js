"use strict";

const ImportSession = require("../../models/ImportSession");
const { parseCsv, ERROR_CODES: CSV_ERROR_CODES } = require("../../utils/csvStreamParser");
const {
  MAX_IMPORT_FILE_BYTES,
  IMPORT_REQUIRED_TARGET_FIELDS,
  IMPORT_SESSION_STATUSES,
  IMPORT_ROW_DECISION_VALUES,
} = require("../../utils/importTypes");
const { suggestColumnMapping, mapAndValidateRow, evaluateImportRow } = require("./importMappingService");

const ERROR_CODES = Object.freeze({
  ...CSV_ERROR_CODES,
  FILE_TOO_LARGE: "IMPORT_FILE_TOO_LARGE",
  INVALID_MAPPING: "IMPORT_INVALID_MAPPING",
  NOT_FOUND: "IMPORT_SESSION_NOT_FOUND",
  SESSION_NOT_PREVIEWING: "IMPORT_SESSION_NOT_PREVIEWING",
  ROW_NOT_FOUND: "IMPORT_ROW_NOT_FOUND",
  INVALID_DECISION: "IMPORT_INVALID_DECISION",
  INVALID_ROW: "IMPORT_INVALID_ROW",
});

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function assertFileSize(fileBuffer) {
  if (!fileBuffer || fileBuffer.length > MAX_IMPORT_FILE_BYTES) {
    throw makeError(
      `Import file exceeds the maximum of ${MAX_IMPORT_FILE_BYTES} bytes.`,
      ERROR_CODES.FILE_TOO_LARGE
    );
  }
}

function parseCsvOrThrow(fileBuffer) {
  try {
    return parseCsv(fileBuffer.toString("utf8"));
  } catch (err) {
    throw makeError(err.message, err.code);
  }
}

function assertRequiredMapping(columnMapping) {
  const mapping = columnMapping || {};
  const missing = IMPORT_REQUIRED_TARGET_FIELDS.filter((field) => {
    const value = mapping[field];
    return typeof value !== "string" || value.trim().length === 0;
  });
  if (missing.length > 0) {
    throw makeError(
      `columnMapping is missing required field(s): ${missing.join(", ")}.`,
      ERROR_CODES.INVALID_MAPPING
    );
  }
}

// Suggestions are optional and must not block preview.
async function safeEnrichRows({ userId, mappedRows }) {
  const fallback = () => mappedRows.map(() => ({ duplicateCandidateExpenseId: null, suggestedCategory: null }));
  try {
    const { enrichRowsWithSuggestions } = require("./importSuggestionService");
    if (typeof enrichRowsWithSuggestions !== "function") {
      return fallback();
    }
    const results = await enrichRowsWithSuggestions({ userId, mappedRows });
    if (!Array.isArray(results) || results.length !== mappedRows.length) {
      return fallback();
    }
    return results;
  } catch (err) {
    console.error("importSuggestionService.enrichRowsWithSuggestions failed; falling back to nulls for this preview.", err);
    return fallback();
  }
}

async function previewImportHeaders({ fileBuffer }) {
  assertFileSize(fileBuffer);
  const { headerRow } = parseCsvOrThrow(fileBuffer);
  return { headerRow, suggestedMapping: suggestColumnMapping({ headerRow }) };
}

function previewFields(row) {
  const { normalizedCategory, validationErrors } = evaluateImportRow(row);
  return { resolvedCategory: normalizedCategory, validationErrors };
}

function sessionFields(sessionDoc) {
  return {
    id: String(sessionDoc._id),
    originalFilename: sessionDoc.originalFilename,
    columnMapping: sessionDoc.columnMapping,
    status: sessionDoc.status,
    committedAt: sessionDoc.committedAt,
    committedCount: sessionDoc.committedCount,
    skippedCount: sessionDoc.skippedCount,
    createdAt: sessionDoc.createdAt,
  };
}

function toSafeShape(sessionDoc) {
  return {
    ...sessionFields(sessionDoc),
    rows: sessionDoc.rows.map((r) => ({
      rowIndex: r.rowIndex,
      raw: r.raw,
      mapped: r.mapped,
      ...previewFields(r),
      duplicateCandidateExpenseId: r.duplicateCandidateExpenseId ? String(r.duplicateCandidateExpenseId) : null,
      suggestedCategory: r.suggestedCategory,
      decision: r.decision,
      committedExpenseId: r.committedExpenseId ? String(r.committedExpenseId) : null,
    })),
  };
}

function toSafeListShape(sessionDoc) {
  return { ...sessionFields(sessionDoc), rowCount: sessionDoc.rows.length };
}

async function createImportSessionPreview({ userId, originalFilename, fileBuffer, columnMapping }) {
  assertFileSize(fileBuffer);
  assertRequiredMapping(columnMapping);

  const { headerRow, rows: dataRows } = parseCsvOrThrow(fileBuffer);

  const mappedResults = dataRows.map((rawRow) => mapAndValidateRow({ headerRow, rawRow, columnMapping }));
  const mappedRows = mappedResults.map((r) => r.mapped);

  const suggestions = await safeEnrichRows({ userId, mappedRows });

  const rows = dataRows.map((rawRow, index) => ({
    rowIndex: index,
    raw: rawRow,
    mapped: mappedResults[index].mapped,
    validationErrors: mappedResults[index].validationErrors,
    duplicateCandidateExpenseId: suggestions[index] ? suggestions[index].duplicateCandidateExpenseId : null,
    suggestedCategory: suggestions[index] ? suggestions[index].suggestedCategory : null,
    decision: "pending",
    committedExpenseId: null,
  }));

  const sessionDoc = await ImportSession.create({
    userId,
    originalFilename: originalFilename || null,
    columnMapping,
    rows,
    status: IMPORT_SESSION_STATUSES.PREVIEWING,
  });

  return toSafeShape(sessionDoc);
}

async function getImportSessionSafeShape({ userId, sessionId }) {
  const doc = await ImportSession.findOne({ _id: sessionId, userId });
  if (!doc) return null;
  return toSafeShape(doc);
}

async function listImportSessionsSafeShape({ userId }) {
  const docs = await ImportSession.find({ userId }).sort({ createdAt: -1 }).limit(50);
  return docs.map(toSafeListShape);
}

async function decideImportRow({ userId, sessionId, rowIndex, decision, category }) {
  const validTargets = IMPORT_ROW_DECISION_VALUES.filter((v) => v !== "pending");
  if (!validTargets.includes(decision)) {
    throw makeError(`decision must be one of: ${validTargets.join(", ")}.`, ERROR_CODES.INVALID_DECISION);
  }

  const doc = await ImportSession.findOne({ _id: sessionId, userId });
  if (!doc) {
    throw makeError("Import session not found.", ERROR_CODES.NOT_FOUND);
  }
  if (doc.status !== IMPORT_SESSION_STATUSES.PREVIEWING) {
    throw makeError("Import session is not in the previewing state.", ERROR_CODES.SESSION_NOT_PREVIEWING);
  }

  const index = Number(rowIndex);
  if (!Number.isInteger(index) || index < 0 || index >= doc.rows.length) {
    throw makeError("Row index is out of bounds for this session.", ERROR_CODES.ROW_NOT_FOUND);
  }

  const row = doc.rows[index];
  const updates = { [`rows.${index}.decision`]: decision };
  if (row.committedExpenseId) {
    throw makeError("This row was already saved. Retry the import to finish.", ERROR_CODES.INVALID_DECISION);
  }
  if (decision === "accept") {
    const { normalizedCategory, validationErrors } = evaluateImportRow(row, category);
    if (validationErrors.length) {
      const error = makeError("Correct this row before accepting it.", ERROR_CODES.INVALID_ROW);
      error.validationErrors = validationErrors;
      throw error;
    }
    updates[`rows.${index}.mapped.expenseCategory`] = normalizedCategory;
  }

  // The session can be claimed between the read and the update.
  const updated = await ImportSession.findOneAndUpdate(
    { _id: sessionId, userId, status: IMPORT_SESSION_STATUSES.PREVIEWING, [`rows.${index}.committedExpenseId`]: null },
    { $set: updates },
    { new: true }
  );
  if (!updated) {
    throw makeError("This preview changed. Refresh before editing.", ERROR_CODES.SESSION_NOT_PREVIEWING);
  }
  return toSafeShape(updated);
}

module.exports = {
  ERROR_CODES,
  previewImportHeaders,
  createImportSessionPreview,
  getImportSessionSafeShape,
  listImportSessionsSafeShape,
  decideImportRow,
  toSafeShape,
};
