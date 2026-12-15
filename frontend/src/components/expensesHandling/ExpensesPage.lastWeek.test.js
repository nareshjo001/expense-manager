import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../query/queryClient";
import api from "../../api/axios";
import { ExpenseInsightsProvider } from "../contexts/ai-contexts/ExpenseInsightsContext";
import ExpensesPage from "./ExpensesPage";

const mockUpdateUrl = jest.fn();
jest.mock("react-router-dom", () => ({
  useSearchParams: () => [new URLSearchParams(), mockUpdateUrl],
}), { virtual: true });
jest.mock("../../api/axios", () => ({ get: jest.fn() }));
jest.mock("../imports/expensesImport", () => ({
  ExpenseItem: ({ expense }) => <span>{expense.expenseName}</span>,
}));
jest.mock("../insights/InlineExpenseInsight", () => ({ items }) => <span>{items?.[0]?.text}</span>);
jest.mock("framer-motion", () => ({ motion: { p: "p" } }));

const coffee = { _id: "1", expenseName: "Coffee", expenseAmount: 120 };
const bread = { _id: "2", expenseName: "Bread", expenseAmount: 80 };
const result = (data, refreshAfterMs, previousData = []) => ({
  data: { success: true, data, previousData, weeklyData: [], refreshAfterMs },
});
function show() {
  return render(<QueryClientProvider client={queryClient}>
    <ExpenseInsightsProvider><ExpensesPage /></ExpenseInsightsProvider>
  </QueryClientProvider>);
}
async function advance(ms) {
  await act(async () => { jest.advanceTimersByTime(ms); });
}
async function settle() {
  for (let i = 0; i < 4; i++) await advance(10);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 15));
  api.get.mockResolvedValueOnce(result([coffee, bread], 30001))
    .mockResolvedValueOnce(result([coffee], 60000, [bread]))
    .mockResolvedValue(result([], null));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test("the rolling deadline refreshes the total and insight, then schedules the next row", async () => {
  show();
  await settle();
  expect(screen.getByText(/Total .*200/)).toBeInTheDocument();
  expect(screen.getByText(/You spent .*200/)).toBeInTheDocument();
  await advance(29960);
  expect(api.get).toHaveBeenCalledTimes(1);
  await advance(1);
  await settle();
  expect(screen.queryByText("Bread")).toBeNull();
  expect(screen.getByText("Coffee")).toBeInTheDocument();
  expect(screen.getByText(/Total .*120/)).toBeInTheDocument();
  expect(screen.getByText(/You spent .*120/)).toBeInTheDocument();
  await advance(60000);
  await settle();
  expect(screen.getByText("No Expenses")).toBeInTheDocument();
  expect(screen.queryByText(/Total |You spent/)).toBeNull();
  await advance(300000);
  expect(api.get).toHaveBeenCalledTimes(3);
});

test.each(["focus", "pageshow", "visibilitychange"])("a late %s event hides expired data during refresh", async event => {
  let finish;
  api.get.mockReset().mockResolvedValueOnce(result([coffee, bread], 30001))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  show();
  await settle();
  jest.setSystemTime(new Date(2026, 11, 31, 15, 1));
  act(() => { (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event)); });
  await settle();
  expect(screen.queryByText("Bread")).toBeNull();
  expect(screen.queryByText(/Total .*200|You spent .*200/)).toBeNull();
  finish(result([coffee], 60000, [bread]));
  await settle();
  expect(screen.getByText(/Total .*120/)).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(2);
});

test("returning within the normal five-minute cache period checks the original deadline", async () => {
  const { unmount } = show();
  await settle();
  unmount();
  await advance(60000);
  expect(api.get).toHaveBeenCalledTimes(1);
  show();
  expect(screen.queryByText("Bread")).toBeNull();
  await settle();
  expect(screen.getByText("Coffee")).toBeInTheDocument();
  expect(api.get).toHaveBeenCalledTimes(2);
});