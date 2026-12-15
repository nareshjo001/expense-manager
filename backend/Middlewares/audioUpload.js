// Dedicated multer factory for SIA voice-input uploads (POST
"use strict";

const multer = require("multer");
const config = require("../sia/config");

function buildAudioUpload() {
  return multer({
    storage: multer.memoryStorage(),
    limits: {
      // Multer 2.5 includes the limit. Keep the original exclusive ceiling.
      fileSize: Math.ceil(config.sttMaxBytes) - 1,
      files: 1,
    },
  });
}

module.exports = { buildAudioUpload };
