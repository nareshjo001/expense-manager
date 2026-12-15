import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { focusManager, QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../query/queryClient";
import { invalidateExpenseQueries } from "../../query/invalidateExpenseQueries";
import { getReport } from "../../api/reportApi";
import { getBudgets } from "../../api/budgetApi";
import { generateAiMonthlySummary, getAiSummaryPreference } from "../../api/aiSummaryApi";
import MonthlyInsightPage from "./MonthlyInsightPage";

jest.mock("../../api/reportApi", () => ({ getReport: jest.fn() }));
jest.mock("../../api/budgetApi", () => ({ getBudgets: jest.fn(), updateBudget: jest.fn() }));
jest.mock("../../api/aiSummaryApi", () => ({
  getAiSummaryPreference: jest.fn(),
  generateAiMonthlySummary: jest.fn(),
  updateAiSummaryPreference: jest.fn(),
}));
jest.mock("../alertsEffects/toastMessages", () => ({}));
jest.mock("react-intersection-observer", () => ({ useInView: () => ({ inView: true }) }));

const december = {
  metadata: { reportPeriod: { year: 2026, month: 12 } },
  summary: { totalSpent: 850, topCategory: "Food" },
  categories: { monthly: { hasData: true, topCategory: { category: "Food", total: 850 } } },
};
const january = {
  metadata: { reportPeriod: { year: 2027, month: 1 } },
  summary: { totalSpent: 42, topCategory: "Travel" },
  categories: { monthly: { hasData: true, topCategory: { category: "Travel", total: 42 } } },
};
const newYear = new Date(2027, 0, 1, 0, 1);
const renderPage = () => render(
  <QueryClientProvider client={queryClient}><MonthlyInsightPage /></QueryClientProvider>
);

// Flush query notifications and the header's follow-up budget request.
async function settle() {
  for (let i = 0; i < 4; i++) {
    await act(async () => { jest.advanceTimersByTime(10); });
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  getReport.mockImplementation(async () => new Date().getFullYear() === 2026 ? december : january);
  getBudgets.mockImplementation(async () => ({
    success: true,
    data: new Date().getFullYear() === 2026
      ? [{ month: "Dec 2026", budget: 1000 }]
      : [{ month: "Jan 2027", budget: 2000 }],
  }));
  getAiSummaryPreference.mockResolvedValue({
    success: true, data: { optedIn: true, regenerationsUsed: 0, regenerationsRemaining: 5 },
  });
  generateAiMonthlySummary.mockResolvedValue({ data: { narrative: "December recap" } });
});

afterEach(() => {
  cleanup();
  focusManager.setFocused(undefined);
  queryClient.clear();
  jest.useRealTimers();
});

function expectJanuary() {
  expect(screen.getByText(/Travel is your top category/)).toBeInTheDocument();
  expect(screen.getByText("Spent: ₹42.00")).toBeInTheDocument();
  expect(screen.getByText("₹2,000.00")).toBeInTheDocument();
  expect(screen.queryByText(/Food is your top category/)).not.toBeInTheDocument();
}

test("an open page switches at midnight and clears the old AI result without generating another", async () => {
  renderPage();
  await settle();
  expect(screen.getByText("Spent: ₹850.00")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Generate summary" }));
  await settle();
  expect(screen.getByText("December recap")).toBeInTheDocument();

  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  expectJanuary();
  expect(screen.queryByText("December recap")).not.toBeInTheDocument();
  expect(generateAiMonthlySummary).toHaveBeenCalledTimes(1);
  expect(getReport).toHaveBeenCalledTimes(2);
  expect(getBudgets).toHaveBeenCalledTimes(2);
});

test("reopening within five minutes never flashes December while January loads", async () => {
  const view = renderPage();
  await settle();
  view.unmount();
  jest.setSystemTime(newYear);
  let finish;
  getReport.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  renderPage();
  expect(screen.queryByText(/Food is your top category/)).not.toBeInTheDocument();
  expect(screen.getByText(/Loading your monthly insights/)).toBeInTheDocument();
  finish(january);
  await settle();
  expectJanuary();
});

test.each(["focus", "visibilitychange", "pageshow"])("a suspended tab catches up on %s", async event => {
  renderPage();
  await settle();
  jest.setSystemTime(newYear);
  const target = event === "visibilitychange" ? document : window;
  fireEvent(target, new Event(event));
  await settle();
  expectJanuary();
  fireEvent(target, new Event(event));
  await settle();
  expect(getReport).toHaveBeenCalledTimes(2);
  expect(getBudgets).toHaveBeenCalledTimes(2);
});

test("a late December request cannot overwrite an empty January", async () => {
  let finish;
  getReport.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  getReport.mockResolvedValueOnce({ metadata: january.metadata, summary: {} });
  getBudgets.mockResolvedValue({ success: true, data: [] });
  renderPage();
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
  finish(december);
  await settle();
  expect(screen.queryByText(/Food is your top category/)).not.toBeInTheDocument();
  expect(screen.getByText("Spent: —")).toBeInTheDocument();
  expect(screen.getByText("₹0.00")).toBeInTheDocument();
});

test("a server still in December cannot label that report January and recovers automatically", async () => {
  jest.setSystemTime(newYear);
  getReport.mockResolvedValueOnce(december);
  renderPage();
  await settle();
  expect(screen.queryByText(/Food is your top category/)).not.toBeInTheDocument();
  expect(screen.getByText(/this month's report/i)).toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(5 * 60000); });
  await settle();
  expectJanuary();
  expect(getReport).toHaveBeenCalledTimes(2);
  getReport.mockResolvedValueOnce({ ...january, summary: { totalSpent: 542 } });
  act(() => { jest.advanceTimersByTime(5 * 60000); });
  await settle();
  expect(getReport).toHaveBeenCalledTimes(3);
  expect(screen.getByText("Spent: ₹542.00")).toBeInTheDocument();
});

test("a hidden page skips polling and still rolls over after a 31-day month", async () => {
  focusManager.setFocused(false);
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  getReport.mockResolvedValueOnce(january).mockResolvedValueOnce({
    metadata: { reportPeriod: { year: 2027, month: 2 } }, summary: { totalSpent: 77 },
  });
  renderPage();
  await settle();
  act(() => { jest.advanceTimersByTime(30 * 86400000); });
  await settle();
  expectJanuary();
  expect(getReport).toHaveBeenCalledTimes(1);
  expect(getBudgets).toHaveBeenCalledTimes(1);
  act(() => { jest.advanceTimersByTime(86400000); });
  await settle();
  expect(screen.getByText("Spent: ₹77.00")).toBeInTheDocument();
  expect(getReport).toHaveBeenCalledTimes(2);
  expect(getBudgets).toHaveBeenCalledTimes(2);
});

test("same-month navigation reuses the cache and expense invalidation still refreshes both queries", async () => {
  const view = renderPage();
  await settle();
  view.unmount();
  renderPage();
  await settle();
  expect(getReport).toHaveBeenCalledTimes(1);
  expect(getBudgets).toHaveBeenCalledTimes(1);
  invalidateExpenseQueries(queryClient);
  await settle();
  expect(getReport).toHaveBeenCalledTimes(2);
  expect(getBudgets).toHaveBeenCalledTimes(2);
});
