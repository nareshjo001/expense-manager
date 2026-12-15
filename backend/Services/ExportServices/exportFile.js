"use strict";

const path = require("path");
const fs = require("fs/promises");
const { EXPORT_STATUSES, isValidFormat } = require("../../utils/exportTypes");

const EXPORTS_DIR = path.resolve(__dirname, "../../generated-exports");

// The file may exist before the worker records its path.
function exportPath({ downloadToken, format, filePath }) {
  if (typeof downloadToken !== "string" || !/^[a-f0-9]{48}$/.test(downloadToken) || !isValidFormat(format)) {
    throw new Error("Invalid generated export identifier");
  }
  const expected = path.join(EXPORTS_DIR, `${downloadToken}.${format}`);
  if (filePath && path.resolve(filePath) !== expected) {
    throw new Error("Generated export path mismatch");
  }
  return expected;
}

async function removeExportFile(request) {
  if (!request.filePath && !request.deletePending && request.status !== EXPORT_STATUSES.PROCESSING &&
      request.status !== EXPORT_STATUSES.FAILED) return;

  const target = exportPath(request);
  try {
    await fs.unlink(target);
  } catch (err) {
    // Keep download tokens and paths out of logs.
    if (err.code !== "ENOENT") throw new Error("Export storage cleanup incomplete");
  }
}

module.exports = { EXPORTS_DIR, exportPath, removeExportFile };
