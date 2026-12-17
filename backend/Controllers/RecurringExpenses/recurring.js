const { calendarParts } = require('../../utils/appCalendar');
const mongoose = require('mongoose');
const { readMinor, toRupees } = require('../../utils/money');
const { dualWriteEnabled } = require('../../utils/moneyMinorSync');
const { isRecurringOccurrence } = require('../../utils/recurringOccurrence');
const { RecurringExpenseModel } = require('../../models/RecurringExpense');
const { ExpenseModel } = require('../../config/Schemas');
const { normalizeCategory } = require('../../utils/categoryNormalization');
const { clearUserExpenseCache } = require('../../utils/expenseCache');

const recurring = async (req, res) => {

   const { expenseId, isRecurring } = req.body;

   if (!expenseId || typeof isRecurring !== "boolean") {
      return res.status(400).json({ message: "Invalid request", success: false });
   }

   if (!mongoose.Types.ObjectId.isValid(expenseId)) {
      return res.status(400).json({ message: "Invalid expense ID", success: false });
   }

   try {

      const expense = await ExpenseModel.findOne({
         _id: expenseId,
         userId: req.userId
      });

      if (!expense) {
         return res.status(404).json({ message: "Expense not found", success: false });
      }

      // Only the original expense controls its schedule.
      if (isRecurringOccurrence(expense)) {
         const owner = !expense.recurringDefinitionId &&
            await RecurringExpenseModel.findOne({ userId: req.userId, expenseId });
         if (!owner) {
            return res.status(409).json({
               success: false,
               errorCode: "RECURRING_OCCURRENCE",
               message: "This payment was logged automatically. Manage its schedule under Recurring."
            });
         }
         if (isRecurring) {
            return res.status(200).json({ message: "Recurring enabled", success: true, isRecurring: true });
         }
      }

      if (isRecurring) {

         const now = new Date();
         // The activation month is already paid. Keep the next run on the UTC schedule.
         const { year, month } = calendarParts(now);
         const nextDueDate = new Date(Math.max(
            Date.UTC(year, month, 1),
            Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)
         ));

         const recurringCategory = normalizeCategory(expense.expenseCategory) || expense.expenseCategory;

         const amountMinor = readMinor(expense, 'expenseAmount');
         if (amountMinor === null || amountMinor <= 0) {
            return res.status(409).json({ success: false, message: 'Check the expense amount before enabling recurring payments.' });
         }
         const keepMinor = dualWriteEnabled() || expense.expenseAmountMinor != null;
         let definition;
         try {
            definition = await RecurringExpenseModel.findOneAndUpdate(
               { userId: req.userId, expenseId },
               {
                  $setOnInsert: {
                     userId: req.userId,
                     expenseId,
                     expenseName: expense.expenseName,
                     expenseCategory: recurringCategory,
                     expenseAmount: toRupees(amountMinor),
                     ...(keepMinor ? { expenseAmountMinor: amountMinor } : {}),
                     lastLoggedDate: new Date(expense.expenseDate),
                     nextDueDate
                  }
               },
               { upsert: true, new: true, setDefaultsOnInsert: true }
            );
         } catch (upsertErr) {
            if (upsertErr.code === 11000) {
               // If another request won the upsert, read its definition.
               definition = await RecurringExpenseModel.findOne({ userId: req.userId, expenseId });
            } else {
               console.error(upsertErr);
               return res.status(500).json({ message: "Internal Server Error", success: false });
            }
         }

         if (!definition) {
            console.error("recurring: definition missing after upsert/replay for", expenseId);
            return res.status(500).json({ message: "Internal Server Error", success: false });
         }

         // The schedule is authoritative if the stored flag lags.
         try {
            await ExpenseModel.updateOne(
               { _id: expenseId, userId: req.userId },
               { $set: { isRecurring: true } }
            );
         } catch (mirrorErr) {
            console.error(mirrorErr);
            return res.status(500).json({ message: "Internal Server Error", success: false });
         }

         await clearUserExpenseCache(req.userId);

         return res.status(200).json({ message: "Recurring enabled", success: true, isRecurring: true });

      } else {

         try {
            const identity = { userId: req.userId, expenseId };
            const removed = await RecurringExpenseModel.findOneAndDelete({
               ...identity, posting: { $ne: true }
            });
            if (!removed && await RecurringExpenseModel.findOne(identity)) {
               return res.status(409).json({
                  message: "Recurring schedule changed or is posting. Refresh and try again.",
                  success: false
               });
            }
         } catch (deleteErr) {
            console.error(deleteErr);
            return res.status(500).json({ message: "Internal Server Error", success: false });
         }

         try {
            await ExpenseModel.updateOne(
               { _id: expenseId, userId: req.userId },
               { $set: { isRecurring: false } }
            );
         } catch (mirrorErr) {
            console.error(mirrorErr);
            return res.status(500).json({ message: "Internal Server Error", success: false });
         }

         await clearUserExpenseCache(req.userId);

         return res.status(200).json({ message: "Recurring disabled", success: true, isRecurring: false });
      }

   } catch (err) {
      console.error(err);
      return res.status(500).json({ message: "Internal Server Error", success: false });
   }
};

module.exports = { recurring };
