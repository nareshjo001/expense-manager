const { UserModel, IncomeModel, ExpenseModel } = require('../../config/Schemas');
const { resolvePeriod } = require('../../Services/InsightServices/periodResolver');
const { readMinor, toMinorUnits, toRupees } = require('../../utils/money');
const { sumByField } = require('../../utils/aggregationHelpers');

const getInsightsHeader = async (req, res) => {
  try {
     // Get userId from verified JWT (set in auth middleware)
    const user = await UserModel.findById(req.userId);
    if (!user) {
      return res.status(401).json({ message: 'User does not exist', success: false });
    }

    const { period } = req.body;

    const range = resolvePeriod(period);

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

    // Aggregate period totals and identify the single largest income source.
    const totalIncome = sumByField(incomeRecords, 'incomeAmount');
    const totalExpenses = sumByField(expenseRecords, 'expenseAmount');
    const topSource = incomeRecords.reduce((top, record) => {
      return !top || readMinor(record, 'incomeAmount') > readMinor(top, 'incomeAmount')
        ? record : top;
    }, null);
    const totalIncomes = incomeRecords.length;
    const balance = toRupees(toMinorUnits(totalIncome) - toMinorUnits(totalExpenses));

    // Build the header summary response.
    const data = {
      totalIncome,
      totalExpenses,
      topSource: topSource ? topSource.incomeSource : "N/A",
      totalIncomes,
      balance,
    }

    res.json({ success: true, periodStart: range.periodStart, data, message: "Insights header data fetched successfully" });

    // Implementation for fetching insights header data
  } catch (error) {
    console.error("Error fetching insights header:", error);
    res.status(500).json({ success: false, message: "Internal server error" });
  }
};

module.exports = {
  getInsightsHeader,
};