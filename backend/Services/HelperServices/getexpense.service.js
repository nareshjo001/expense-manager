const { toMinorUnits, toRupees } = require('../../utils/money');
const { calendarParts, resolveMonthRange } = require('../ChartServices/chartRangeResolver');
const { normalizeCategoryForGrouping } = require('../../utils/categoryNormalization');

const groupByCategoryHelper = (expenses) => {
    return expenses.reduce((groups, exp) => {
            const cat = normalizeCategoryForGrouping(exp.expenseCategory);
            if(!groups[cat]) groups[cat] = [];
            groups[cat].push(exp);
            return groups;
        }, {});
}

const sortDescending = (expenses) => {
    return expenses.sort((a, b) =>
        b.expenseDate - a.expenseDate
    );
};

const sortAscending = (expenses) => {
    return expenses.sort((a, b) =>
        a.expenseDate - b.expenseDate
    );
};

const bucketByWeek = (expenses = [], options = {}) => {
    if (!Array.isArray(expenses)) return [];
    
    const { labelType = 'date' } = options;
    
    if (labelType === 'weekNumber') {
        // Week 1 includes the first day even when the week is partial.
        const totals = new Map();
        for (const exp of expenses) {
            const { year, month, day } = calendarParts(exp.expenseDate);
            const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
            const mondayOffset = (firstWeekday + 6) % 7;
            const week = 1 + Math.floor((day - 1 + mondayOffset) / 7);
            totals.set(week, (totals.get(week) || 0) + toMinorUnits(Number(exp.expenseAmount || 0)));
        }
        return [...totals].sort(([a], [b]) => a - b)
            .map(([week, total]) => ({ week: `Week ${week}`, total: toRupees(total) }));
    }

    const weeks = {};

    expenses.forEach(exp => {
        const date = new Date(exp.expenseDate);

        const weekStart = new Date(date);
        const day = weekStart.getDay();
        const diff = weekStart.getDate() - day + (day === 0 ? -6 : 1);
        weekStart.setDate(diff);
        weekStart.setHours(0,0,0,0);

        const key = weekStart.toISOString().slice(0,10);
        weeks[key] = (weeks[key] || 0) + toMinorUnits(Number(exp.expenseAmount || 0));
    });

    const sortedWeeks = Object.entries(weeks)
        .map(([week, total]) => ({ week, total: toRupees(total) }))
        .sort((a, b) => new Date(a.week) - new Date(b.week));

    return sortedWeeks;
};

const groupByMonth = (allExpenses = [], now = new Date()) => {
    const history = [];
    const { year, month } = calendarParts(now);
    for (let i = 1; i <= 3; i++) {
        const { startDate: monthStart, endDate: monthEnd } = resolveMonthRange(year, month - i);
        const prior = calendarParts(monthStart);
        const monthExpenses = allExpenses.filter(e =>
            e.expenseDate >= monthStart &&
            e.expenseDate <= monthEnd
        );

        history.push({
            month: `${prior.year}-${prior.month}`,
            categories: groupByCategoryHelper(monthExpenses),
        });
    }

    return history;
}

module.exports = {
    groupByMonth,
    groupByCategoryHelper,
    sortDescending,
    sortAscending,
    bucketByWeek
}
