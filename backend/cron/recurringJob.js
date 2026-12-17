const crypto = require('crypto');
const { readMinor, toRupees } = require('../utils/money');
const cron = require('node-cron');

const { RecurringExpenseModel } = require('../models/RecurringExpense');
const { ExpenseModel, UserModel } = require('../config/Schemas');
const Notification = require("../models/Notification");

const { sendPush } = require('../Services/push.service');
const { clearUserExpenseCache } = require('../utils/expenseCache');
const { normalizeCategory, UNCATEGORIZED } = require('../utils/categoryNormalization');
const { reserve, abandon, synchronizeAfterMutation } = require('../Services/syncRecoveryService');
const { runWithLease } = require('../utils/jobLease');
const { calendarDateInZone, resolveTimeZone } = require('../Services/RecurringServices/upcomingProjection');

const JOB_NAME = "recurringJob";
const LEASE_TTL_MS = 10 * 60 * 1000;

cron.schedule("30 20 * * *", async () => {
   await runWithLease(JOB_NAME, LEASE_TTL_MS, runRecurringJob, { failOpen: true });
});

async function runRecurringJob() {

   try {

      console.log("Recurring cron running at:", new Date());

      const now = new Date();

      // Skip users awaiting deletion.
      const pendingDeletionUsers = await UserModel.find({ deletionRequestedAt: { $ne: null } })
         .select('_id')
         .lean();
      const pendingDeletionUserIds = new Set(pendingDeletionUsers.map((u) => String(u._id)));

      const dueExpensesRaw = await RecurringExpenseModel.find({
         nextDueDate: { $lte: now },
         status: 'active'
      }).lean();
      const dueExpenses = dueExpensesRaw.filter((r) => !pendingDeletionUserIds.has(String(r.userId)));

      if (!dueExpenses.length) return;

      for (const recurring of dueExpenses) {

         const originalNextDue = recurring.nextDueDate;
         // Only user edits bump the schedule version.
         const dueFilter = {
            _id: recurring._id,
            userId: recurring.userId,
            status: 'active',
            nextDueDate: originalNextDue,
            scheduleVersion: recurring.scheduleVersion ?? null,
            posting: { $ne: true }
         };

         if (recurring.endDate && originalNextDue > recurring.endDate) {
            const endedResult = await RecurringExpenseModel.findOneAndUpdate(
               dueFilter,
               { $set: { status: 'ended', endedAt: new Date() } }
            );

            if (endedResult) {
               const endedNotification = await Notification.create({
                  userId: recurring.userId,
                  title: "Recurring Expense Ended",
                  message: `${recurring.expenseName} has reached its end date and will no longer be logged.`,
                  type: "recurring-expense-ended"
               });

               const endedPushResult = await sendPush(
                  recurring.userId.toString(),
                  endedNotification.title,
                  endedNotification.message,
                  { type: endedNotification.type }
               );

               await Notification.updateOne(
                  { _id: endedNotification._id },
                  endedPushResult.success
                     ? { pushStatus: "sent" }
                     : endedPushResult.suppressed
                     ? { pushStatus: "suppressed" }
                     : {
                          pushStatus: "failed",
                          retryCount: 1,
                          nextRetryAt: new Date(Date.now() + 5 * 60 * 1000)
                       }
               );
            }

            continue;
         }

         const newNextDue = new Date(Date.UTC(
            originalNextDue.getUTCFullYear(),
            originalNextDue.getUTCMonth() + 1,
            1,
            0, 0, 0
         ));

         const timeZone = resolveTimeZone(process.env.APP_TIME_ZONE);
         const dueCalendarDate = calendarDateInZone(new Date(originalNextDue), timeZone);

         if (Array.isArray(recurring.skippedDates) && recurring.skippedDates.includes(dueCalendarDate)) {
            await RecurringExpenseModel.findOneAndUpdate(
               dueFilter,
               {
                  $set: {
                     lastLoggedDate: new Date(),
                     nextDueDate: newNextDue
                  },
                  $pull: {
                     skippedDates: dueCalendarDate
                  }
               }
            );
            continue;
         }

         const occurrenceId = crypto
            .createHash("sha256")
            .update(`${recurring._id}:${originalNextDue.toISOString()}`)
            .digest("hex");

         const normalizedRecurringCategory = normalizeCategory(recurring.expenseCategory) || UNCATEGORIZED;

         const amountMinor = readMinor(recurring, 'expenseAmount');
         if (amountMinor === null || amountMinor <= 0) {
            console.error("Recurring cron: invalid amount before posting.");
            continue;
         }
         const occurrenceExpenseDate = new Date();

         const reserved = await reserve({
            userId: recurring.userId,
            budgetDates: [occurrenceExpenseDate],
            reserveReport: true,
         });

         // Serialize posting with lifecycle changes on the same schedule.
         let claimed;
         try {
            claimed = await RecurringExpenseModel.findOneAndUpdate(
               recurring.posting ? { ...dueFilter, posting: true } : dueFilter,
               { $set: { posting: true } }
            );
         } catch {
            // The claim may have succeeded even if the reply was lost.
            console.error("Recurring cron: could not confirm schedule claim.");
         }
         if (!claimed) {
            await abandon({
               userId: recurring.userId,
               budgetTokens: reserved.budgetReservations.map((r) => r.token),
               reportToken: reserved.reportReservation && reserved.reportReservation.token,
            });
            continue;
         }

         let expense = null;
         let wasNewInsert = false;
         try {
            expense = await ExpenseModel.create({
               userId: recurring.userId,
               id: occurrenceId,
               expenseName: recurring.expenseName,
               expenseCategory: normalizedRecurringCategory,
               expenseAmount: toRupees(amountMinor),
               ...(recurring.expenseAmountMinor != null ? { expenseAmountMinor: amountMinor } : {}),
               expenseDate: occurrenceExpenseDate,
               expenseDescription: "Auto logged recurring expense",
               isRecurring: true,
               recurringDefinitionId: recurring._id
            });
            wasNewInsert = true;
         } catch (createErr) {
            if (createErr && createErr.code === 11000) {
               expense = await ExpenseModel.findOne({ userId: recurring.userId, id: occurrenceId }).lean();
               if (!expense) {
                  console.error("Recurring cron: duplicate occurrence could not be confirmed.");
                  continue;
               }
            } else {
               console.error("Recurring cron: expense insert failed.");
               continue;
            }
         }

         await RecurringExpenseModel.findOneAndUpdate(
            { ...dueFilter, posting: true },
            {
               $set: {
                  posting: false,
                  lastLoggedDate: new Date(),
                  nextDueDate: newNextDue
               }
            }
         );

         if (!wasNewInsert) {
            const derivedData = await synchronizeAfterMutation({
               userId: recurring.userId,
               budgetDates: [occurrenceExpenseDate],
               budgetTokens: reserved.budgetReservations.map((r) => r.token),
               reportToken: reserved.reportReservation && reserved.reportReservation.token,
            }).catch(() => {
               console.error("Recurring cron: replay reconciliation failed.");
               return null;
            });
            if (derivedData && derivedData.recoveryPending) {
               console.error("Recurring cron: report/budget synchronization remains pending after replay.");
            }
            continue;
         }

         await clearUserExpenseCache(recurring.userId);

         const derivedData = await synchronizeAfterMutation({
            userId: recurring.userId,
            budgetDates: [expense.expenseDate],
            budgetTokens: reserved.budgetReservations.map((r) => r.token),
            reportToken: reserved.reportReservation && reserved.reportReservation.token,
         });
         if (derivedData.recoveryPending) {
            console.error("Recurring cron: report/budget synchronization remains pending.");
         }

         const notification = await Notification.create({
            userId: recurring.userId,
            title: "Recurring Expense Added 💸",
            message: `${recurring.expenseName} has been logged ✅`,
            type: "recurring-expense",
            relatedId: expense._id
         });

         const pushResult = await sendPush(
            recurring.userId.toString(),
            notification.title,
            notification.message,
            { type: notification.type }
         );

         if (pushResult.success) {
            await Notification.updateOne(
               { _id: notification._id },
               {
                  pushStatus: "sent"
               }
            );

         } else if (pushResult.suppressed) {
            await Notification.updateOne(
               { _id: notification._id },
               { pushStatus: "suppressed" }
            );

         } else {
            await Notification.updateOne(
               { _id: notification._id },
               {
                  pushStatus: "failed",
                  retryCount: 1,
                  nextRetryAt: new Date(Date.now() + 5 * 60 * 1000)
               }
            );
         }

         console.log("Processed recurring expense.");
      }
   } catch {
      console.error("Recurring cron failed.");
   }

}
