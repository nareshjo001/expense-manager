const { UserModel, IncomeModel } = require('../../config/Schemas');
const { resolvePeriod } = require('../../Services/InsightServices/periodResolver');
const { resolveLimit, decodeCursor, buildCursorFilter, paginateResults, PaginationValidationError } = require('../../utils/pagination');
const { withMinorFieldsAll } = require('../../utils/moneyView');

const getIncome = async (req, res) => {
  try {
    const user = await UserModel.findById(req.userId);
    if (!user) {
      return res.status(401).json({ message: 'User does not exist', success: false });
    }

    const { period, limit: rawLimit, cursor: rawCursor } = req.query || {};
    const range = period ? resolvePeriod(period) : null;

    if (period && !range) {
      return res.status(400).json({
        success: false,
        message: 'Invalid period. Use current_month or financial_year.',
      });
    }

    let limit;
    let cursor;
    try {
      limit = resolveLimit(rawLimit);
      cursor = decodeCursor(rawCursor);
    } catch (validationErr) {
      if (validationErr instanceof PaginationValidationError) {
        return res.status(400).json({ message: validationErr.message, success: false, errorCode: validationErr.code });
      }
      throw validationErr;
    }

    const filter = { userId: user._id };
    if (range) {
      filter.incomeDate = {
        $gte: range.startDate,
        $lt: range.endDate,
      };
    }

    // Fetch one extra row to detect the next page.
    const paginatedFilter = { ...filter, ...buildCursorFilter(cursor, 'incomeDate') };
    const documents = await IncomeModel.find(paginatedFilter)
      .sort({ incomeDate: -1, _id: -1 })
      .limit(limit + 1)
      .lean();

    const { page, hasMore, nextCursor } = paginateResults(documents, limit, 'incomeDate');

    res.status(200).json({
      message: 'Income records retrieved successfully',
      success: true,
      ...(range ? { periodStart: range.periodStart } : {}),
      data: withMinorFieldsAll(page, ['incomeAmount']),
      hasMore,
      nextCursor,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Internal Server Error', success: false });
  }
};

module.exports = { getIncome };
