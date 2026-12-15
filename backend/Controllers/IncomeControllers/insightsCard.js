const { UserModel, IncomeModel, ExpenseModel } = require('../../config/Schemas');
const { getFinancialRunwayData, getSavingsRateData, getIncomeDependencyData } = require('../../Services/InsightServices/income.service');
const { resolvePeriod } = require('../../Services/InsightServices/periodResolver');
const { dayOrdinal } = require('../../utils/appCalendar');
const { sumByField } = require('../../utils/aggregationHelpers');

const getInsightsCard = async (req, res) => {
  try {
     // Get userId from verified JWT (set in auth middleware)
    const user = await UserModel.findById(req.userId);
    if (!user) {
      return res.status(401).json({ message: 'User does not exist', success: false });
    }

    const { period } = req.body || {};

    const now = new Date();
    const range = resolvePeriod(period, now);

    if (!range) {
      return res.status(400).json({
        success: false,
        message: 'Invalid period. Use current_month or financial_year.',
      });
    }

    const { startDate, endDate } = range;

    // Independent queries — run concurrently instead of sequentially.
    const [incomeRecords, expenseRecords] = await Promise.all([
      IncomeModel.find({
        userId: user._id,
        incomeDate: {
          $gte: startDate,
          $lt: endDate,
        },
      }).sort({ incomeDate: -1 }),

      ExpenseModel.find({
        userId: user._id,
        expenseDate: {
          $gte: startDate,
          $lt: endDate,
        },
      }).sort({ expenseDate: -1 }),
    ]);

    // Aggregate period totals and the tracking window the runway is based on.
    const totalIncome = sumByField(incomeRecords, 'incomeAmount');
    const totalExpenses = sumByField(expenseRecords, 'expenseAmount');
    const trackedDays = Math.max(1, dayOrdinal(now) - dayOrdinal(startDate) + 1);

    // Derive the three insight cards from the aggregated totals.
    const runwayData = getFinancialRunwayData(
      totalIncome,
      totalExpenses,
      trackedDays,
      now
    );

    const savingsRateData = getSavingsRateData(
      totalIncome,
      totalExpenses
    );

    const incomeDependencyData = getIncomeDependencyData(incomeRecords);

    const data = {
      runwayData,
      savingsRateData,
      incomeDependencyData,
    }

    res.json({ success: true, periodStart: range.periodStart, data, message: "Insights card data fetched successfully" });

    // Implementation for fetching insights card data
  } catch (error) {
    console.error("Error fetching insights card:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

module.exports = {
  getInsightsCard,
};