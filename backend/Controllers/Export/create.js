"use strict";

const { createExportRequest, ERROR_CODES } = require("../../Services/ExportServices/exportRequestService");
const { parseDateRange } = require("../../utils/calendarDateRange");
const { MAX_EXPORT_ROWS } = require("../../utils/exportTypes");

const ERROR_MESSAGES = {
  [ERROR_CODES.INVALID_DOMAIN]: "domain must be one of: expenses, income, budgets, all",
  [ERROR_CODES.INVALID_FORMAT]: "format must be one of: csv, json",
  [ERROR_CODES.INVALID_COMBINATION]: 'domain "all" can only be exported as json',
  [ERROR_CODES.TOO_MANY_ROWS]: `Requested export exceeds the maximum of ${MAX_EXPORT_ROWS} rows. Narrow the date range and try again.`,
};

const createExport = async (req, res) => {
  try {
    const body = req.body || {};
    const { domain, format } = body;

    if (!domain || !format) {
      return res.status(400).json({
        message: "domain and format are required",
        success: false,
        errorCode: "MISSING_FIELDS",
      });
    }

    const { dateFrom, dateTo, calendarTimeZone } = parseDateRange(body.dateFrom, body.dateTo);
    if (dateFrom === null || dateTo === null) {
      return res.status(400).json({
        message: "dateFrom and dateTo must be valid dates when provided",
        success: false,
        errorCode: "INVALID_DATE",
      });
    }

    if (domain !== "budgets") {
      if (!dateFrom || !dateTo) {
        return res.status(400).json({
          message: "Start date and end date are required",
          success: false,
          errorCode: "MISSING_DATES",
        });
      }
      if (dateFrom > dateTo) {
        return res.status(400).json({
          message: "Start date cannot be after end date",
          success: false,
          errorCode: "INVALID_DATE_RANGE",
        });
      }
    }

    const result = await createExportRequest({ userId: req.userId, domain, format, dateFrom, dateTo, calendarTimeZone });

    if (result.mode === "sync") {
      res.setHeader("Content-Type", result.contentType);
      res.setHeader("Content-Disposition", `attachment; filename="${result.fileName}"`);
      return res.status(200).send(result.content);
    }

    return res.status(202).json({
      message: "Export queued",
      success: true,
      data: {
        id: result.id,
        status: result.status,
        domain: result.domain,
        format: result.format,
        expiresAt: null,
      },
    });
  } catch (err) {
    if (err && err.code && ERROR_MESSAGES[err.code]) {
      return res.status(400).json({
        message: ERROR_MESSAGES[err.code],
        success: false,
        errorCode: err.code,
      });
    }
    console.error(err);
    return res.status(500).json({ message: "Internal Server Error", success: false });
  }
};

module.exports = { createExport };
