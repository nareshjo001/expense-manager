// Bump this version when stored reports need regeneration.
"use strict";

const CURRENT_REPORT_VERSION = 13;

const isCurrentReport = (report) => {
  if (!report || typeof report !== "object") return false;
  const { metadata } = report;
  if (!metadata || typeof metadata !== "object") return false;
  return typeof metadata.version === "number" && metadata.version >= CURRENT_REPORT_VERSION;
};

module.exports = {
  CURRENT_REPORT_VERSION,
  isCurrentReport,
};
