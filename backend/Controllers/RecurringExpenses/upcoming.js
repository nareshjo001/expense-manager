"use strict";

const { RecurringExpenseModel } = require("../../models/RecurringExpense");
const { projectUpcoming, MAX_PROJECTION_DAYS } = require("../../Services/RecurringServices/upcomingProjection");
const { toMinorOrNull, moneyResponse } = require("../../utils/moneyView");

const DEFAULT_WINDOW_DAYS = 92;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function parseDateParam(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return fallback;
  const parsed = new Date(String(raw));
  if (Number.isNaN(parsed.getTime())) {
    const err = new Error("from and to must be valid dates");
    err.statusCode = 400;
    throw err;
  }
  return parsed;
}

const getUpcoming = async (req, res) => {
  try {
    const now = new Date();

    let from;
    let to;
    try {
      from = parseDateParam(req.query.from, new Date(now.getTime() - MS_PER_DAY));
      to = parseDateParam(req.query.to, new Date(now.getTime() + DEFAULT_WINDOW_DAYS * MS_PER_DAY));
    } catch (validationErr) {
      return res.status(400).json({ message: validationErr.message, success: false });
    }

    if (to <= from) {
      return res.status(400).json({ message: "to must be after from", success: false });
    }

    const windowDays = Math.ceil((to - from) / MS_PER_DAY);
    if (windowDays > MAX_PROJECTION_DAYS) {
      return res.status(400).json({
        message: `Requested window of ${windowDays} days exceeds the maximum of ${MAX_PROJECTION_DAYS}`,
        success: false,
        errorCode: "WINDOW_TOO_LARGE",
      });
    }

    const definitions = await RecurringExpenseModel.find({ userId: req.userId, status: 'active' }).lean();

    const { occurrences, summary, nextEntry } = projectUpcoming(definitions, { from, to, now });

    const withMinor = occurrences.map((o) => moneyResponse({
      ...o,
      expenseAmountMinor:
        o.expenseAmountMinor !== null ? o.expenseAmountMinor : toMinorOrNull(o.expenseAmount),
    }, ["expenseAmount"]));

    const totalMinor = withMinor.reduce(
      (sum, o) => (typeof o.expenseAmountMinor === "number" ? sum + o.expenseAmountMinor : sum),
      0
    );

    return res.status(200).json({
      message: "Success",
      success: true,
      data: withMinor,
      summary: { ...summary, totalMinor },
      window: { from: from.toISOString(), to: to.toISOString() },
      // Only the default upper bound moves with time.
      nextEntryAt: nextEntry && !String(req.query.to ?? "").trim()
        ? new Date(nextEntry.getTime() - DEFAULT_WINDOW_DAYS * MS_PER_DAY).toISOString()
        : null,
      generatedAt: now.toISOString(),
    });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ message: "Internal Server Error", success: false });
  }
};

module.exports = { getUpcoming };
