import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../query/queryClient";
import api from "../../api/axios";
import { ExpenseInsightsProvider } from "../contexts/ai-contexts/ExpenseInsightsContext";
import ExpensesPage from "./ExpensesPage";

let mockPeriod;
const mockUpdateUrl = jest.fn();
jest.mock("react-router-dom", () => ({
  useSearchParams: () => [new URLSearchParams("mode=bycategory&period=" + mockPeriod), mockUpdateUrl],
}), { virtual: true });
jest.mock("../../api/axios", () => ({ get: jest.fn() }));
jest.mock("../imports/expensesImport", () => ({
  ExpenseItem: ({ expense }) => <span>{expense.expenseName}</span>,
}));
jest.mock("../insights/InlineExpenseInsight", () => ({ items }) => items ? <span>Category insight</span> : null);
jest.mock("framer-motion", () => ({ motion: { p: "p" } }));

function show(period) {
  mockPeriod = period;
  return render(<QueryClientProvider client={queryClient}>
    <ExpenseInsightsProvider><ExpensesPage /></ExpenseInsightsProvider>
  </QueryClientProvider>);
}
async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => { jest.advanceTimersByTime(20); });
}
const response = name => ({ data: { success: true, pastThreeMonths: Array.from({ length: 3 }, () => ({ categories: {} })), data: name ? {
  Food: [{ _id: name, expenseName: name, expenseAmount: 120, expenseCategory: "Food" }],
} : {} } });

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  api.get.mockResolvedValueOnce(response("Coffee")).mockResolvedValue(response("Tea"));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test.each([["thismonth", "2027-01"], ["thisyear", "2027"]])(
  "%s replaces rows at midnight and reuses the new period on return", async (period, expected) => {
    const { unmount } = show(period);
    await settle();
    expect(screen.getByText("Coffee")).toBeInTheDocument();
    act(() => { jest.advanceTimersByTime(60000); });
    await settle();
    expect(screen.queryByText("Coffee")).toBeNull();
    expect(screen.getByText("Tea")).toBeInTheDocument();
    expect(api.get.mock.calls[1][1].params).toEqual({ period, calendarPeriod: expected });
    unmount();
    show(period);
    await settle();
    expect(screen.getByText("Tea")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledTimes(2);
  }
);

test("a sleeping tab hides stale totals and insight while the new empty month loads", async () => {
  jest.setSystemTime(new Date(2026, 10, 30, 23, 59));
  let finish;
  api.get.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  show("thismonth");
  await settle();
  expect(screen.getByText("Category insight")).toBeInTheDocument();
  expect(screen.getByText(/Total .*120/)).toBeInTheDocument();
  jest.setSystemTime(new Date(2026, 11, 1, 0, 1));
  act(() => { window.dispatchEvent(new Event("focus")); });
  await settle();
  expect(screen.queryByText("Category insight")).toBeNull();
  expect(screen.queryByText(/Total .*120/)).toBeNull();
  expect(screen.queryByText("Coffee")).toBeNull();
  finish(response(null));
  await settle();
  expect(screen.getByText("No Expenses")).toBeInTheDocument();
  expect(screen.queryByText("Category insight")).toBeNull();
});

test.each(["thismonth", "thisyear"])("%s checks for server postings without a page switch", async period => {
  jest.setSystemTime(new Date(2027, 0, 1, 20, 29));
  const { unmount } = show(period);
  await settle();
  expect(screen.getByText("Coffee")).toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(5 * 60000); });
  await settle();
  expect(screen.getByText("Tea")).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(2);
  unmount();
  act(() => { jest.advanceTimersByTime(5 * 60000); });
  expect(api.get).toHaveBeenCalledTimes(2);
});

test("This Year keeps its current data at an ordinary month boundary", async () => {
  jest.setSystemTime(new Date(2026, 10, 30, 23, 59));
  show("thisyear");
  await settle();
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Coffee")).toBeInTheDocument();
});
