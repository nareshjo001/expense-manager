export const queryKeys = {
  reports: {
    all: ["reports"],
    monthly: (month) => [...queryKeys.reports.all, month],
  },

  expenses: {
    all: ["expenses"],
    lists: () => [...queryKeys.expenses.all, "list"],
    list: (filters) => [...queryKeys.expenses.lists(), filters],
    detail: (expenseId) => [
      ...queryKeys.expenses.all,
      "detail",
      expenseId,
    ],
  },

  budgets: {
    all: ["budgets"],
    history: (month) => [...queryKeys.budgets.all, "history", month],
    categoryAll: () => [...queryKeys.budgets.all, "category"],
    category: (month) => [...queryKeys.budgets.categoryAll(), month],
    categorySummary: (month, day) => [
      ...queryKeys.budgets.category(month),
      month === day.slice(0, 7) ? day : day.slice(0, 7),
    ],
  },

  merchantRules: {
    all: ["merchantRules"],
  },

  recurring: {
    all: ["recurring"],
    lists: () => [...queryKeys.recurring.all, "list"],
    upcoming: (filters) => [
      ...queryKeys.recurring.all,
      "upcoming",
      ...(filters ? [filters] : []),
    ],
    detail: (id) => [...queryKeys.recurring.all, "detail", id],
  },

  notificationPreferences: {
    all: ["notificationPreferences"],
  },

  exports: {
    all: ["exports"],
    lists: () => [...queryKeys.exports.all, "list"],
  },

  aiSummary: {
    all: ["aiSummary"],
    preference: () => [...queryKeys.aiSummary.all, "preference"],
    monthlyPreference: (month) => [...queryKeys.aiSummary.preference(), month],
  },

  receipts: {
    all: ["receipts"],
    lists: () => [...queryKeys.receipts.all, "list"],
    list: (filters) => [...queryKeys.receipts.lists(), filters],
    detail: (id) => [...queryKeys.receipts.all, "detail", id],
    duplicates: (id) => [...queryKeys.receipts.all, "duplicates", id],
  },

  imports: {
    all: ["imports"],
    list: () => [...queryKeys.imports.all, "list"],
    detail: (id) => [...queryKeys.imports.all, "detail", id],
  },

  income: {
    all: ["income"],
    list: (period, start) => period
      ? [...queryKeys.income.all, "list", period, start]
      : [...queryKeys.income.all, "list", "all"],
    summary: (period, start) => [...queryKeys.income.all, "summary", period, start],
    insights: (period, day) => [...queryKeys.income.all, "insights", period, day],
  },

  sia: {
    all: ["sia"],
    status: () => [...queryKeys.sia.all, "status"],
    sessions: {
      all: () => [...queryKeys.sia.all, "sessions"],
      list: () => [...queryKeys.sia.sessions.all(), "list"],
      messages: (sessionId) => [
        ...queryKeys.sia.sessions.all(),
        "messages",
        sessionId,
      ],
    },
    preference: () => [...queryKeys.sia.all, "preference"],
  },

  charts: {
    all: ["charts"],
    bar: (filters) => [
      ...queryKeys.charts.all,
      "bar",
      filters,
    ],
    trend: (filters) => [
      ...queryKeys.charts.all,
      "trend",
      filters,
    ],
    loggedYears: () => [
      ...queryKeys.charts.all,
      "logged-years",
    ],
    pie: (filters) => [
      ...queryKeys.charts.all,
      "pie",
      filters,
    ],
  },
};
