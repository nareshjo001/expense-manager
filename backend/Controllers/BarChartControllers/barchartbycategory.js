const { UserModel } = require('../../config/Schemas');
const { getCategoryBreakdown } = require('../../Services/ChartServices/chart.service');
const { resolveMonthRange, resolveYearRange, resolveCurrentYearRange } = require('../../Services/ChartServices/chartRangeResolver');

const barchartbycategory = async (req, res) => {
  try {
    // Validate authenticated user
    const user = await UserModel.findById(req.userId);
    if (!user) {
      return res.status(401).json({ message: 'User does not exist', success: false });
    }

    const { month, year } = req.query;
    if (year !== undefined && (month !== undefined || typeof year !== 'string' || !/^[1-9]\d{3}$/.test(year))) {
      return res.status(400).json({ message: 'Provide either a four-digit year or a month', success: false });
    }

    let startDate, endDate;

    if (month) {
      // Parse year and month from query
      const [monthYear, monthNum] = month.split("-").map(Number);
      ({ startDate, endDate } = resolveMonthRange(monthYear, monthNum));
    } else if (year) {
      // The device may enter the new year before or after the server.
      ({ startDate, endDate } = resolveYearRange(Number(year)));
    } else {
      // Older clients omit the year.
      ({ startDate, endDate } = resolveCurrentYearRange());
    }

    // Category totals for the resolved range
    const result = await getCategoryBreakdown({
      userId: req.userId,
      startDate,
      endDate,
      type: 'total'
    });

    // Send success response
    res.status(200).json({ success: true, data: result });

  } catch (err) {
      // Handle server errors
      console.error("Error in barchartbycategory:", err);
      res.status(500).json({ message: "Internal Server Error", success: false });
  }
};

module.exports = { barchartbycategory };
