"use strict";

const { removeExportFile } = require("../ExportServices/exportFile");
const { runWithLease } = require("../../utils/jobLease");
const { EXPORT_STATUSES } = require("../../utils/exportTypes");
const ImportSession = require("../../models/ImportSession");
const ExportRequest = require("../../models/ExportRequest");
const NotificationPreference = require("../../models/NotificationPreference");
const SiaPreference = require("../../models/SiaPreference");
const AiSummaryPreference = require("../../models/AiSummaryPreference");

const { ExpenseModel, IncomeModel, BudgetModel, MlFeedbackModel, UserModel } = require("../../config/Schemas");
const MerchantCategoryRule = require("../../models/MerchantCategoryRule");
const { RecurringExpenseModel } = require("../../models/RecurringExpense");
const FinancialReport = require("../../models/Report");
const PendingSync = require("../../models/PendingSync");
const Notification = require("../../models/Notification");
const SiaSession = require("../../models/SiaSession");
const SiaMessage = require("../../models/SiaMessage");
const SiaRequest = require("../../models/SiaRequest");
const Receipt = require("../../models/Receipt");
const { CategoryBudgetModel } = require("../../models/CategoryBudget");
const { deleteReceiptObject } = require("../ReceiptServices/receiptStorageAdapter");

async function deleteExpensesStep(userId) { await ExpenseModel.deleteMany({ userId }); }
async function deleteIncomesStep(userId) { await IncomeModel.deleteMany({ userId }); }
async function deleteBudgetsStep(userId) { await BudgetModel.deleteMany({ userId }); }
async function deleteCategoryBudgetsStep(userId) { await CategoryBudgetModel.deleteMany({ userId }); }
async function deleteMerchantCategoryRulesStep(userId) { await MerchantCategoryRule.deleteMany({ userId }); }
async function deleteRecurringExpensesStep(userId) { await RecurringExpenseModel.deleteMany({ userId }); }

async function deleteImportSessionsStep(userId) { await ImportSession.deleteMany({ userId }); }
async function deleteNotificationPreferencesStep(userId) { await NotificationPreference.deleteMany({ userId }); }
async function deleteSiaPreferencesStep(userId) { await SiaPreference.deleteMany({ userId }); }
async function deleteAiSummaryPreferencesStep(userId) { await AiSummaryPreference.deleteMany({ userId }); }

async function deleteReceiptsStep(userId) {
  const receipts = await Receipt.find({ userId }).select("_id storageKey").lean();
  for (const { _id, storageKey } of receipts) {
    // Missing images count as already removed on retries.
    try {
      await deleteReceiptObject(storageKey);
    } catch {
      throw new Error("Receipt storage cleanup incomplete");
    }
    await Receipt.deleteOne({ _id, userId, storageKey });
  }
}

async function deleteExportRequestsStep(userId) {
  // Claim queued exports before a worker can start them.
  await ExportRequest.deleteMany({ userId, status: EXPORT_STATUSES.QUEUED });
  const readRequests = () => ExportRequest.find({ userId })
    .select("_id status filePath downloadToken format deletePending").lean();
  const removeRequests = async (requests, lease) => {
    for (const request of requests) {
      if (lease && !lease.isHeld()) throw new Error("Export cleanup lease lost");
      if (request.status === EXPORT_STATUSES.QUEUED) throw new Error("New export queued during purge");
      await removeExportFile(request);
      await ExportRequest.deleteOne({ _id: request._id, userId });
    }
  };

  const requests = await readRequests();
  if (!requests.some((request) => request.status === EXPORT_STATUSES.PROCESSING)) {
    return removeRequests(requests);
  }

  const result = await runWithLease("exportGeneration", 5 * 60 * 1000, async (lease) => {
    await removeRequests(await readRequests(), lease);
  }, { failOpen: false });
  if (!result.ran) throw new Error("Export generation still active or unavailable");
}

async function deleteMlFeedbackStep(userId) { await MlFeedbackModel.deleteMany({ userId }); }
async function deleteNotificationsStep(userId) { await Notification.deleteMany({ userId }); }
async function deletePendingSyncStep(userId) { await PendingSync.deleteMany({ user: userId }); }
async function deleteFinancialReportStep(userId) { await FinancialReport.deleteMany({ user: userId }); }
async function deleteSiaMessagesStep(userId) { await SiaMessage.deleteMany({ user: userId }); }
async function deleteSiaSessionsStep(userId) { await SiaSession.deleteMany({ user: userId }); }
async function deleteSiaRequestsStep(userId) { await SiaRequest.deleteMany({ user: userId }); }
// Delete the user last so interrupted cleanup can resume.
async function deleteUserStep(userId) { await UserModel.deleteOne({ _id: userId }); }

const TIER_B_STEPS = [
  { name: "delete-export-requests", run: deleteExportRequestsStep },
  { name: "delete-import-sessions", run: deleteImportSessionsStep },
  { name: "delete-expenses", run: deleteExpensesStep },
  { name: "delete-incomes", run: deleteIncomesStep },
  { name: "delete-budgets", run: deleteBudgetsStep },
  { name: "delete-category-budgets", run: deleteCategoryBudgetsStep },
  { name: "delete-merchant-category-rules", run: deleteMerchantCategoryRulesStep },
  { name: "delete-recurring-expenses", run: deleteRecurringExpensesStep },
  { name: "delete-receipts", run: deleteReceiptsStep },
  { name: "delete-ml-feedback", run: deleteMlFeedbackStep },
  { name: "delete-notifications", run: deleteNotificationsStep },
  { name: "delete-pending-sync", run: deletePendingSyncStep },
  { name: "delete-financial-report", run: deleteFinancialReportStep },
  { name: "delete-sia-messages", run: deleteSiaMessagesStep },
  { name: "delete-sia-sessions", run: deleteSiaSessionsStep },
  { name: "delete-sia-requests", run: deleteSiaRequestsStep },
  { name: "delete-notification-preferences", run: deleteNotificationPreferencesStep },
  { name: "delete-sia-preferences", run: deleteSiaPreferencesStep },
  { name: "delete-ai-summary-preferences", run: deleteAiSummaryPreferencesStep },
  { name: "delete-user", run: deleteUserStep },
];

module.exports = {
  TIER_B_STEPS,
  deleteExportRequestsStep,
  deleteImportSessionsStep,
  deleteNotificationPreferencesStep,
  deleteSiaPreferencesStep,
  deleteAiSummaryPreferencesStep,
  deleteExpensesStep,
  deleteIncomesStep,
  deleteBudgetsStep,
  deleteCategoryBudgetsStep,
  deleteMerchantCategoryRulesStep,
  deleteRecurringExpensesStep,
  deleteReceiptsStep,
  deleteMlFeedbackStep,
  deleteNotificationsStep,
  deletePendingSyncStep,
  deleteFinancialReportStep,
  deleteSiaMessagesStep,
  deleteSiaSessionsStep,
  deleteSiaRequestsStep,
  deleteUserStep,
};
