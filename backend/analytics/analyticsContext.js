const { calendarParts, startOfDay, daysInMonth } = require("../utils/appCalendar");
const { getMonthKey } = require("../utils/monthKeyNormalization");
const { readRupees, readMinor, toRupees } = require("../utils/money");
const dataProvider = require("./dataProvider");
const { annotateRecurringState } = require("../Services/RecurringServices/recurringStateService");
const {
    buildCompletedMonthSeries,
    computeCurrentPartialMonthTotal,
    buildCompletedMonthCategorySeries,
    countActiveDays,
} = require("./forecastInputAggregator");
const { buildCurrentMonthForecastInput } = require("./currentMonthForecastInputAggregator");

const asArray = (value) => (Array.isArray(value) ? value : []);

const createAnalyticsContext = async (userId, { analysisDate } = {}) => {
    const suppliedDate = analysisDate instanceof Date ? new Date(analysisDate.getTime()) : null;
    const now = suppliedDate && !Number.isNaN(suppliedDate.getTime()) ? suppliedDate : new Date();
    const [
        currentMonthExpenses,
        previousMonthExpenses,
        currentYearExpenses,
        previousYearExpenses,
        budgetHistory
    ] = await Promise.all([
        dataProvider.getCurrentMonthExpenses(userId, now),
        dataProvider.getPreviousMonthExpenses(userId, now),
        dataProvider.getCurrentYearExpenses(userId, now),
        dataProvider.getPreviousYearExpenses(userId, now),
        dataProvider.getAllBudgets(userId)
    ]);

    const rawCurrentMonth = asArray(currentMonthExpenses);
    const rawPreviousMonth = asArray(previousMonthExpenses);
    const rawCurrentYear = asArray(currentYearExpenses);
    const rawPreviousYear = asArray(previousYearExpenses);
    const safeBudgetHistory = asArray(budgetHistory).map(row => {
        if (!row) return row;
        return {
            ...row,
            budget: readRupees(row, "budget") ?? row.budget,
            spent: readRupees(row, "spent") ?? row.spent,
        };
    });

    const mergedForAnnotation = [
        ...rawCurrentMonth,
        ...rawPreviousMonth,
        ...rawCurrentYear,
        ...rawPreviousYear,
    ];
    const annotatedMerged = await annotateRecurringState(userId, mergedForAnnotation);
    let annotationOffset = 0;
    const takeAnnotated = (originalRange) => {
        const slice = annotatedMerged.slice(annotationOffset, annotationOffset + originalRange.length);
        annotationOffset += originalRange.length;
        return slice.map(row => {
            const amount = readRupees(row, "expenseAmount");
            return amount === null ? row : { ...row, expenseAmount: amount };
        });
    };

    const safeCurrentMonth = takeAnnotated(rawCurrentMonth);
    const safePreviousMonth = takeAnnotated(rawPreviousMonth);
    const safeCurrentYear = takeAnnotated(rawCurrentYear);
    const safePreviousYear = takeAnnotated(rawPreviousYear);

    const { year, month, day } = calendarParts(now);
    const currentMonthKey = getMonthKey(now);

    const currentMonthBudgetDoc = safeBudgetHistory.find(
    b => b.month === currentMonthKey
    );

    const sumExpenses = (safeCurrentMonth) =>
        toRupees(asArray(safeCurrentMonth).reduce((sum, e) => sum + (readMinor(e, "expenseAmount") ?? 0), 0));

    const currentMonthEntry = {
        month: currentMonthKey,
        budget: Number(currentMonthBudgetDoc?.budget) || 0,
        spent: sumExpenses(safeCurrentMonth),
    };

    const pastMonthsHistory = safeBudgetHistory.filter((b) => b?.month !== currentMonthKey);

    const budgetAnalyzerHistory = [currentMonthEntry, ...pastMonthsHistory];

    const startOfToday = startOfDay(year, month, day);
    const startOfTomorrow = startOfDay(year, month, day + 1);
    const startOfYesterday = startOfDay(year, month, day - 1);

    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const monday = day - (weekday + 6) % 7;
    const startOfWeek = startOfDay(year, month, monday);
    const startOfPreviousWeek = startOfDay(year, month, monday - 7);
    const endOfPreviousWeek = startOfWeek;

    const quarterMonth = 1 + 3 * Math.floor((month - 1) / 3);
    const startOfQuarter = startOfDay(year, quarterMonth);
    const startOfPreviousQuarter = startOfDay(year, quarterMonth - 3);
    const endOfPreviousQuarter = startOfQuarter;

    const filterBetween = (expenses, start, end) => {
        return asArray(expenses).filter((e) => {
            const d = new Date(e?.expenseDate);
            if (Number.isNaN(d.getTime())) return false;
            return d >= start && d < end;
        });
    };

    const recentExpensePool = [...safePreviousYear, ...safeCurrentYear];

    const currentMonthStart = startOfDay(year, month);

    const forecastMonthlySeries = buildCompletedMonthSeries(recentExpensePool, currentMonthStart);
    const forecastCurrentPartialMonthTotal = computeCurrentPartialMonthTotal(safeCurrentMonth);

    const forecastCategorySeries = buildCompletedMonthCategorySeries(recentExpensePool, currentMonthStart);
    const forecastActiveDays = countActiveDays(recentExpensePool, currentMonthStart);

    const forecastTargetMonthKey = getMonthKey(startOfDay(year, month + 1));
    const forecastTargetMonthBudget =
        safeBudgetHistory.find((entry) => entry?.month === forecastTargetMonthKey) ?? null;

    const currentMonthForecastInput = buildCurrentMonthForecastInput({
        recentExpensePool,
        currentMonthExpenses: safeCurrentMonth,
        currentMonthStart,
        asOfDate: now,
    });

    const trendData = {
        today: filterBetween(recentExpensePool, startOfToday, startOfTomorrow),
        yesterday: filterBetween(recentExpensePool, startOfYesterday, startOfToday),
        currentWeek: filterBetween(recentExpensePool, startOfWeek, startOfTomorrow),
        previousWeek: filterBetween(recentExpensePool, startOfPreviousWeek, endOfPreviousWeek),
        currentQuarter: filterBetween(recentExpensePool, startOfQuarter, startOfTomorrow),
        previousQuarter: filterBetween(
        recentExpensePool,
        startOfPreviousQuarter,
        endOfPreviousQuarter
        ),
    };

    return {
        currentMonthExpenses: safeCurrentMonth,
        previousMonthExpenses: safePreviousMonth,
        currentYearExpenses: safeCurrentYear,
        previousYearExpenses: safePreviousYear,
        budgetHistory: budgetAnalyzerHistory,
        trendData,
        daysInMonth: daysInMonth(now),
        recentExpensePool,
        currentMonthStart,
        forecastMonthlySeries,
        forecastCurrentPartialMonthTotal,
        forecastCategorySeries,
        forecastActiveDays,
        forecastTargetMonthBudget,
        forecastCurrentMonthBudget: currentMonthBudgetDoc ?? null,
        currentMonthForecastInput,
    };

};

module.exports = {
    createAnalyticsContext
};
