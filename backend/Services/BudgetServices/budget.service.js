const { Types } = require('mongoose');
const { startOfDay, startOfMonth } = require('../../utils/appCalendar');
const { expenseTotalStages } = require('../../utils/aggregationHelpers');
const { ExpenseModel, BudgetModel } = require('../../config/Schemas');
const { getMonthRange } = require('../HelperServices/datecal.service');
const { getMonthKey, parseMonthKey } = require('../../utils/monthKeyNormalization');

const getMonthAnchor = (date) => {
    return startOfMonth(date);
};

const getMonthAnchorFromKey = (monthKey) => {
    const parsed = parseMonthKey(monthKey);
    if (!parsed) return null;
    return startOfDay(parsed.year, parsed.monthIndex0Based + 1);
};

const recalculateBudget = async (userId, date, options = {}) => {
    const { fenceRevision } = options;

    const { monthStart, monthEnd } = getMonthRange(date);

    const totalSpent = await ExpenseModel.aggregate([
        {
            $match: {
                userId: typeof userId === 'string' && Types.ObjectId.isValid(userId) ? new Types.ObjectId(userId) : userId,
                expenseDate: { $gte: monthStart, $lt: monthEnd }
            }
        },
        ...expenseTotalStages(null)
    ]);

    const spentAmount = totalSpent.length > 0 ? totalSpent[0].total : 0;

    const month = getMonthKey(monthStart);

    if (fenceRevision === undefined || fenceRevision === null) {
        // Prevent an older recalculation from overwriting newer spending.
        return await BudgetModel.findOneAndUpdate(
            { userId, month },
            { $set: { spent: spentAmount } },
            { new: true, runValidators: true }
        );
    }

    const updated = await BudgetModel.findOneAndUpdate(
        {
            userId,
            month,
            $or: [
                { syncRevision: { $exists: false } },
                { syncRevision: { $lte: fenceRevision } },
            ],
        },
        { $set: { spent: spentAmount, syncRevision: fenceRevision } },
        { new: true, runValidators: true }
    );

    if (updated) {
        return updated;
    }

    const existing = await BudgetModel.findOne({ userId, month }).select('_id syncRevision').lean();
    if (existing) {
        const skipped = { skipped: true, reason: 'superseded' };
        if (Number.isFinite(existing.syncRevision)) {
            skipped.currentRevision = existing.syncRevision;
        }
        return skipped;
    }
    return null;
};

const setBudgetForCurrentMonth = async (userId, budgetAmount) => {
  const { monthStart } = getMonthRange(new Date());

  const month = getMonthKey(monthStart);

  await BudgetModel.findOneAndUpdate(
    { userId, month },
    { $set: { budget: budgetAmount } },
    { upsert: true, runValidators: true }
  );

  await recalculateBudget(userId, monthStart);
};

module.exports = { recalculateBudget, setBudgetForCurrentMonth, getMonthKey, getMonthAnchor, getMonthAnchorFromKey };
