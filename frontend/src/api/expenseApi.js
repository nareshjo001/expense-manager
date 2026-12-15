import api from "./axios";

export const getLastWeekExpenses = async (signal) => {
  const { data } = await api.get("/expense/last-week", { signal });
  return data;
};

export const getExpensesByCategory = async (period, signal, calendarPeriod) => {
  const { data } = await api.get("/expense/by-category", {
    params: { period, calendarPeriod },
    signal,
  });
  return data;
};

export const searchExpenses = async (startDate, endDate, signal, options) => {
  const { data } = await api.get("/expense/search", {
    params: {
      startDate,
      endDate,
      ...(options?.limit ? { limit: options.limit } : {}),
      ...(options?.cursor ? { cursor: options.cursor } : {}),
      ...(options?.nameContains ? { nameContains: options.nameContains } : {}),
      ...(options?.category ? { category: options.category } : {}),
      ...(options?.minAmount !== undefined ? { minAmount: options.minAmount } : {}),
      ...(options?.maxAmount !== undefined ? { maxAmount: options.maxAmount } : {}),
      ...(options?.isRecurring !== undefined ? { isRecurring: options.isRecurring } : {}),
    },
    signal,
  });
  return data;
};

export const addExpense = async (payload) => {
  const { data } = await api.post("/expense/add-expense", payload);
  return data;
};

export const getExpenseEditData = async (expenseId, signal) => {
  const { data } = await api.get("/expense/expense-edit-data", {
    params: { expenseId },
    signal,
  });
  return data;
};

export const updateExpense = async (editID, payload) => {
  const { data } = await api.put("/expense/update-expense", payload, {
    params: { editID },
  });
  return data;
};

// This endpoint expects the ID in the request body.
export const deleteExpense = async (id) => {
  const { data } = await api.delete("/expense/delete-expense", {
    data: { id },
  });
  return data;
};

export const updateRecurringStatus = async (expenseId, isRecurring) => {
  const { data } = await api.patch("/api/recurring", { expenseId, isRecurring });
  return data;
};
