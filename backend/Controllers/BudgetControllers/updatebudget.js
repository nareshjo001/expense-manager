const { moneyResponse } = require('../../utils/moneyView');
const { UserModel, BudgetModel } = require('../../config/Schemas');
const { budgetWriteDate } = require('../../Services/BudgetServices/budgetWriteMonth');
const { getMonthKey } = require('../../Services/BudgetServices/budget.service');
const syncRecoveryService = require('../../Services/syncRecoveryService');
const { clearUserExpenseCache } = require('../../utils/expenseCache');

const updatebudget = async (req, res) => {
    try {
        const user = await UserModel.findById(req.userId);
        if(!user) {
            return res.status(401).json({ message: 'User does not exist', success: false});
        }

        const { budget } = req.body;

        if (
          budget === undefined ||
          budget === null ||
          budget === '' ||
          (typeof budget !== 'number' && typeof budget !== 'string')
        ) {
          return res.status(400).json({ message: 'Budget amount is required', success: false });
        }

        const budgetAmount = Number(budget);

        if (!Number.isFinite(budgetAmount) || budgetAmount < 0) {
          return res.status(400).json({ message: 'Budget amount must be a valid, non-negative number', success: false });
        }

        const budgetDate = budgetWriteDate(req.body);
        if (!budgetDate) {
          return res.status(400).json({ success: false, message: 'Check the current month and reopen the budget before saving.' });
        }
        const currentMonthYear = getMonthKey(budgetDate);

        // Reserve recovery before writing so a crash cannot leave spending stale.
        const { budgetReservations } = await syncRecoveryService.reserve({
          userId: user._id,
          budgetDates: [budgetDate],
        });

        await BudgetModel.findOneAndUpdate(
          { userId: user._id, month: currentMonthYear },
          { $set: { budget: budgetAmount } },
          { new: true, upsert: true, runValidators: true }
        );

        await clearUserExpenseCache(user._id);

        const derivedData = await syncRecoveryService.synchronizeAfterMutation({
          userId: user._id,
          budgetDates: [budgetDate],
          budgetTokens: budgetReservations.map((r) => r.token),
        });

        // Read back the recomputed balance before responding.
        const updatedBudget = await BudgetModel.findOne({ userId: user._id, month: currentMonthYear }).lean();

        res.status(200).json({ message: 'Success', data: moneyResponse(updatedBudget, ['budget', 'spent']), success: true, derivedData });

      } catch(err) {
        console.error(err);
        res.status(500).json({ message: 'Internal Server Error', success: false });
    }
}

module.exports = { updatebudget };