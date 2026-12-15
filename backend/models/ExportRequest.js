const mongoose = require("mongoose");

const exportRequestSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: "users",
    required: true,
  },
  domain: {
    type: String,
    enum: ["expenses", "income", "budgets", "all"],
    required: true,
  },
  format: {
    type: String,
    enum: ["csv", "json"],
    required: true,
  },
  dateFrom: { type: Date, default: null },
  dateTo: { type: Date, default: null },
  calendarTimeZone: { type: String },
  status: {
    type: String,
    enum: ["queued", "processing", "ready", "failed", "expired"],
    default: "queued",
    required: true,
  },
  downloadToken: {
    type: String,
    required: true,
    unique: true,
  },
  // Store a server-relative path only.
  filePath: { type: String, default: null },
  deletePending: { type: Boolean, index: { sparse: true } },
  fileName: { type: String, default: null },
  rowCount: { type: Number, default: null },
  sizeBytes: { type: Number, default: null },
  errorMessage: { type: String, default: null },
  readyAt: { type: Date, default: null },
  expiresAt: { type: Date, default: null },
}, { timestamps: true });

exportRequestSchema.index({ userId: 1, createdAt: -1 });
exportRequestSchema.index({ status: 1, expiresAt: 1 });

module.exports = mongoose.model("ExportRequest", exportRequestSchema);
