"use strict";

const mongoose = require("mongoose");
const { Schema } = mongoose;
const {
  RECEIPT_SCHEMA_VERSION,
  RECEIPT_REVIEW_STATUS_VALUES,
  SUPPORTED_RECEIPT_MIME_TYPES,
} = require("../utils/receiptLifecycle");
const { DUPLICATE_STATUS_VALUES } = require("../utils/duplicateDetectionRules");

const receiptSchema = new Schema(
  {
    userId: {
      type: Schema.Types.ObjectId,
      ref: "users",
      required: true,
    },

    storageKey: {
      type: String,
      required: true,
      unique: true,
    },

    mimeType: {
      type: String,
      enum: SUPPORTED_RECEIPT_MIME_TYPES,
      required: true,
    },
    sizeBytes: { type: Number, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },

    uploadedAt: { type: Date, required: true, default: Date.now },

    extractedFields: {
      type: Schema.Types.Mixed,
      required: true,
    },
    extractedFieldsSchemaVersion: {
      type: Number,
      required: true,
      default: RECEIPT_SCHEMA_VERSION,
    },

    reviewStatus: {
      type: String,
      enum: RECEIPT_REVIEW_STATUS_VALUES,
      required: true,
    },
    reviewedAt: { type: Date, default: null },

    linkedExpenseId: {
      type: Schema.Types.ObjectId,
      ref: "expenses",
      default: null,
    },
    linkedAt: { type: Date, default: null },

    retentionStartedAt: { type: Date, default: null },

    contentHash: {
      type: String,
      required: true,
    },

    duplicateSignature: {
      normalizedMerchant: { type: String, default: null },
      normalizedDate: { type: String, default: null },
      amountCents: { type: Number, default: null },
    },

    duplicateStatus: {
      type: String,
      enum: DUPLICATE_STATUS_VALUES,
      default: "unreviewed",
    },
    // Only linked duplicates reference an existing receipt.
    duplicateOfReceiptId: {
      type: Schema.Types.ObjectId,
      ref: "Receipt",
      default: null,
    },
  },
  { timestamps: true }
);

receiptSchema.index({ userId: 1, uploadedAt: -1 });
receiptSchema.index({ userId: 1, linkedExpenseId: 1 });
receiptSchema.index({ linkedExpenseId: 1, uploadedAt: 1 });

receiptSchema.index({ userId: 1, contentHash: 1 });
receiptSchema.index({
  userId: 1,
  "duplicateSignature.normalizedMerchant": 1,
  "duplicateSignature.normalizedDate": 1,
});

module.exports = mongoose.model("Receipt", receiptSchema);
