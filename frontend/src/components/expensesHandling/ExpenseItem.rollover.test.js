import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../query/queryClient";
import api from "../../api/axios";
import ExpensesPage from "./ExpensesPage";

const mockUpdateUrl = jest.fn();
jest.mock("react-router-dom", () => ({
  useSearchParams: () => [new URLSearchParams("mode=custom&start=2026-12-01&end=2026-12-31"), mockUpdateUrl],
  useNavigate: () => jest.fn(),
}), { virtual: true });
jest.mock("../../api/axios", () => ({ get: jest.fn() }));
jest.mock("../imports/expensesImport", () => ({
  ExpenseItem: require("./ExpenseItem").default,
  formatDateRange: (start, end) => start + " to " + end,
}));
jest.mock("../../hooks/mutations/useUpdateRecurringMutation", () => ({
  useUpdateRecurringMutation: () => ({}),
}));
jest.mock("../alertsEffects/toastMessages", () => ({}));
jest.mock("../contexts/ai-contexts/ExpenseInsightsContext", () => ({ useExpenseInsights: () => ({}) }));
jest.mock("../insights/InlineExpenseInsight", () => () => null);
jest.mock("framer-motion", () => ({ motion: { p: "p" } }));

async function show(day, now = new Date(2026, 11, day, 23, 59)) {
  jest.setSystemTime(now);
  const data = [day, day - 1].map(d => ({
    _id: String(d), expenseName: "Coffee", expenseCategory: "Food", expenseAmount: 120,
    expenseDate: new Date(2026, 11, d, 23, 58).toISOString(),
  }));
  api.get.mockResolvedValue({ data: { success: true, data, hasMore: false } });
  render(<QueryClientProvider client={queryClient}><ExpensesPage /></QueryClientProvider>);
  for (let i = 0; i < 4; i++) await act(async () => { jest.advanceTimersByTime(10); });
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test.each([14, 31])("cards change together at local midnight after Dec %i", async day => {
  await show(day);
  act(() => { jest.advanceTimersByTime(59959); });
  expect(screen.getByText("Today • " + day + " Dec 2026")).toBeInTheDocument();
  expect(screen.getByText("1 day ago • " + (day - 1) + " Dec 2026")).toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(1); });
  expect(screen.getByText("1 day ago • " + day + " Dec 2026")).toBeInTheDocument();
  expect(screen.getByText("2 days ago • " + (day - 1) + " Dec 2026")).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(1);
});

test.each(["focus", "pageshow", "visibilitychange"])("cards catch up after sleeping through midnight on %s", async event => {
  await show(31);
  expect(screen.getByText("Today • 31 Dec 2026")).toBeInTheDocument();
  jest.setSystemTime(new Date(2027, 0, 2, 0, 1));
  act(() => { (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event)); });
  expect(screen.getByText("2 days ago • 31 Dec 2026")).toBeInTheDocument();
  expect(screen.getByText("3 days ago • 30 Dec 2026")).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(1);
});

test("opening just after New Year counts calendar days for late expenses", async () => {
  await show(31, new Date(2027, 0, 1, 0, 1));
  expect(screen.getByText("1 day ago • 31 Dec 2026")).toBeInTheDocument();
  expect(screen.getByText("2 days ago • 30 Dec 2026")).toBeInTheDocument();
});