const { calendarParts, startOfDay } = require("../utils/appCalendar");
const { fetchExpenseRaw } = require('../Controllers/GetExpenseControllers/fetchExpenses');
const { fetchBudgets } = require('../Controllers/BudgetControllers/fetchBudgets');

const resolveNow = (asOfDate) => {
  const date = asOfDate instanceof Date ? new Date(asOfDate.getTime()) : new Date();
  return Number.isNaN(date.getTime()) ? new Date() : date;
};

// The expense query includes its upper bound.
function periodExpenses(userId, asOfDate, offset, annual) {
  const { year, month } = calendarParts(resolveNow(asOfDate));
  const first = annual ? 1 + 12 * offset : month + offset;
  const start = startOfDay(year, first);
  const next = startOfDay(year, first + (annual ? 12 : 1));
  return fetchExpenseRaw(start, new Date(next.getTime() - 1), userId);
}

const getCurrentMonthExpenses = (id, date) => periodExpenses(id, date, 0, false);
const getPreviousMonthExpenses = (id, date) => periodExpenses(id, date, -1, false);
const getCurrentYearExpenses = (id, date) => periodExpenses(id, date, 0, true);
const getPreviousYearExpenses = (id, date) => periodExpenses(id, date, -1, true);

const getAllBudgets = async (userId) => {
  const budgets = await fetchBudgets(userId);

  return budgets;
};

module.exports = { 
  getCurrentMonthExpenses, 
  getPreviousMonthExpenses, 
  getCurrentYearExpenses, 
  getPreviousYearExpenses, 
  getAllBudgets 
};
