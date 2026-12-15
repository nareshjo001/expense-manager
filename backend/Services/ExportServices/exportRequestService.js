"use strict";

const crypto = require("crypto");
const { removeExportFile } = require("./exportFile");
const { calendarFormatter } = require("../../utils/calendarDateRange");
const ExportRequest = require("../../models/ExportRequest");
const {
  countExportRows,
  generateExportPayload,
  ERROR_CODES: GENERATION_ERROR_CODES,
} = require("./exportGenerationService");
const {
  EXPORT_STATUSES,
  EXPORT_FORMATS,
  SYNC_ROW_LIMIT,
  MAX_EXPORT_ROWS,
  isValidDomain,
  isValidFormat,
  isDomainFormatCombinationValid,
  buildExportFileName,
} = require("../../utils/exportTypes");

const ERROR_CODES = Object.freeze({
  ...GENERATION_ERROR_CODES,
  NOT_FOUND: "NOT_FOUND",
});

function makeError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function assertValidExportRequest(domain, format) {
  if (!isValidDomain(domain)) {
    throw makeError(`createExportRequest: invalid domain "${domain}".`, ERROR_CODES.INVALID_DOMAIN);
  }
  if (!isValidFormat(format)) {
    throw makeError(`createExportRequest: invalid format "${format}".`, ERROR_CODES.INVALID_FORMAT);
  }
  if (!isDomainFormatCombinationValid(domain, format)) {
    throw makeError(
      `createExportRequest: domain "${domain}" cannot be exported as "${format}".`,
      ERROR_CODES.INVALID_COMBINATION
    );
  }
}

function generateDownloadToken() {
  return crypto.randomBytes(24).toString("hex");
}

function toSafeShape(doc) {
  // Show the original date-picker labels even on a different host.
  const formatter = doc.calendarTimeZone ? calendarFormatter(doc.calendarTimeZone) : null;
  return {
    id: String(doc._id),
    domain: doc.domain,
    format: doc.format,
    dateFrom: formatter && doc.dateFrom ? formatter.format(doc.dateFrom) : doc.dateFrom,
    dateTo: formatter && doc.dateTo ? formatter.format(doc.dateTo) : doc.dateTo,
    status: doc.status,
    rowCount: doc.rowCount,
    sizeBytes: doc.sizeBytes,
    fileName: doc.fileName,
    errorMessage: doc.status === EXPORT_STATUSES.FAILED ? doc.errorMessage : null,
    readyAt: doc.readyAt,
    expiresAt: doc.expiresAt,
    createdAt: doc.createdAt,
    downloadUrl: doc.status === EXPORT_STATUSES.READY ? `/api/export/download/${doc.downloadToken}` : null,
  };
}

async function createExportRequest({ userId, domain, format, dateFrom, dateTo, calendarTimeZone }) {
  assertValidExportRequest(domain, format);

  const rowCount = await countExportRows({ userId, domain, dateFrom, dateTo });
  if (rowCount > MAX_EXPORT_ROWS) {
    throw makeError(
      `createExportRequest: row count ${rowCount} exceeds the maximum of ${MAX_EXPORT_ROWS}.`,
      ERROR_CODES.TOO_MANY_ROWS
    );
  }

  if (rowCount < SYNC_ROW_LIMIT) {
    const { content, contentType } = await generateExportPayload({ userId, domain, format, dateFrom, dateTo, calendarTimeZone });
    const fileName = buildExportFileName(domain, format);
    const downloadToken = generateDownloadToken();

    const created = await ExportRequest.create({
      userId,
      domain,
      format,
      dateFrom: dateFrom || null,
      dateTo: dateTo || null,
      calendarTimeZone,
      status: EXPORT_STATUSES.READY,
      downloadToken,
      fileName,
      rowCount,
      sizeBytes: Buffer.byteLength(content, "utf8"),
      readyAt: new Date(),
    });

    return { mode: "sync", id: String(created._id), content, contentType, fileName, rowCount };
  }

  const downloadToken = generateDownloadToken();
  const created = await ExportRequest.create({
    userId,
    domain,
    format,
    dateFrom: dateFrom || null,
    dateTo: dateTo || null,
    calendarTimeZone,
    status: EXPORT_STATUSES.QUEUED,
    downloadToken,
  });

  return {
    mode: "queued",
    id: String(created._id),
    status: created.status,
    domain: created.domain,
    format: created.format,
  };
}

async function listExportRequests({ userId }) {
  const docs = await ExportRequest.find({ userId }).sort({ createdAt: -1 }).lean();
  return docs.map(toSafeShape);
}

async function getExportRequestStatus({ userId, id }) {
  const doc = await ExportRequest.findOne({ _id: id, userId }).lean();
  if (!doc) {
    throw makeError(`getExportRequestStatus: no export request "${id}" for this user.`, ERROR_CODES.NOT_FOUND);
  }
  return toSafeShape(doc);
}

async function resolveDownload({ userId, token }) {
  const now = new Date();
  const doc = await ExportRequest.findOne({
    downloadToken: token,
    userId,
    status: EXPORT_STATUSES.READY,
  }).lean();

  if (!doc) {
    throw makeError("resolveDownload: no ready export for this token/user.", ERROR_CODES.NOT_FOUND);
  }

  if (doc.expiresAt && doc.expiresAt <= now) {
    throw makeError("resolveDownload: export has expired.", ERROR_CODES.NOT_FOUND);
  }

  const contentType = doc.format === EXPORT_FORMATS.CSV ? "text/csv" : "application/json";
  const fileName = doc.fileName || buildExportFileName(doc.domain, doc.format);

  if (doc.filePath) {
    return { filePath: doc.filePath, fileName, contentType };
  }

  const { content } = await generateExportPayload({
    userId,
    domain: doc.domain,
    format: doc.format,
    dateFrom: doc.dateFrom,
    dateTo: doc.dateTo,
    calendarTimeZone: doc.calendarTimeZone,
  });

  return { content, fileName, contentType };
}

async function finishExportDeletion(doc) {
  await removeExportFile(doc);
  await ExportRequest.findOneAndDelete({ _id: doc._id, userId: doc.userId, deletePending: true });
}

async function deleteExportRequest({ userId, id }) {
  // Revoke the download and any active worker claim together.
  const doc = await ExportRequest.findOneAndUpdate(
    { _id: id, userId },
    { $set: { status: EXPORT_STATUSES.EXPIRED, deletePending: true } },
    { returnDocument: "before" }
  );
  if (!doc) {
    throw makeError(`deleteExportRequest: no export request "${id}" for this user.`, ERROR_CODES.NOT_FOUND);
  }

  await finishExportDeletion(doc);
  return { id: String(doc._id), success: true };
}

module.exports = {
  ERROR_CODES,
  createExportRequest,
  listExportRequests,
  getExportRequestStatus,
  resolveDownload,
  deleteExportRequest,
  finishExportDeletion,
  generateDownloadToken,
};
