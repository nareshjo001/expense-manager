import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../../query/queryClient";
import { getIncome, getIncomeSummary, getIncomeInsights } from "../../../api/incomeApi";
import IncomeInsights from "./IncomeInsights";

jest.mock("../../../api/incomeApi", () => ({
  getIncome: jest.fn(), getIncomeSummary: jest.fn(), getIncomeInsights: jest.fn(),
}));
jest.mock("../../alertsEffects/toastMessages", () => ({}));
jest.mock("react-intersection-observer", () => ({ useInView: () => ({ inView: true }) }));

const january = new Date(2027, 0, 1, 0, 1);
const renderPage = () => render(
  <QueryClientProvider client={queryClient}><IncomeInsights /></QueryClientProvider>
);
const chooseMonthly = () => fireEvent.change(screen.getByRole("combobox"), { target: { value: "current_month" } });
const openList = () => fireEvent.click(screen.getByRole("button", { name: /View/ }));
async function settle() {
  for (let i = 0; i < 4; i++) {
    await act(async () => { jest.advanceTimersByTime(20); });
  }
}
async function crossMidnight() {
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
}
function dataFor(period, now = new Date()) {
  const monthly = period === "current_month";
  const periodStart = monthly
    ? (now.getFullYear() === 2026 ? "2026-12" : "2027-01")
    : (now.getFullYear() === 2027 && now.getMonth() >= 3 ? "2027-04" : "2026-04");
  const empty = periodStart.startsWith("2027");
  const row = { _id: "salary", incomeSource: "Salary", incomeAmount: 5000, incomeDate: "2026-12-03" };
  const summary = empty
    ? { totalIncome: 0, totalExpenses: 0, totalIncomes: 0, balance: 0, topSource: "N/A" }
    : { totalIncome: 5000, totalExpenses: 850, totalIncomes: 1, balance: 4150, topSource: "Salary" };
  const panels = empty ? {} : {
    runwayData: { runwayDays: now.getDate() === 31 ? 156 : 157 },
    savingsRateData: { savingsRate: 83, netBalance: 4150 },
    incomeDependencyData: { dependencyPercent: 100 },
  };
  const wrap = data => ({ success: true, periodStart, data });
  return { summary: wrap(summary), panels: wrap(panels), list: wrap(empty ? [] : [row]) };
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  getIncomeSummary.mockImplementation(async period => dataFor(period).summary);
  getIncomeInsights.mockImplementation(async period => dataFor(period).panels);
  getIncome.mockImplementation(async period => dataFor(period).list);
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});
function expectEmpty() {
  expect(screen.getByText("Spent: ₹0.00")).toBeInTheDocument();
  expect(screen.getByText("No income records")).toBeInTheDocument();
  expect(screen.getByText("No runway data available")).toBeInTheDocument();
  expect(screen.queryByText("Salary")).not.toBeInTheDocument();
  expect(screen.queryByText("83%")).not.toBeInTheDocument();
}

test.each(["current_month", "financial_year"])("%s refreshes cards and the open income list", async period => {
  if (period === "financial_year") jest.setSystemTime(new Date(2027, 2, 31, 23, 59));
  renderPage();
  if (period === "current_month") chooseMonthly();
  await settle();
  openList();
  await settle();
  expect(screen.getAllByText("Salary")).toHaveLength(2);
  await crossMidnight();
  expectEmpty();
  expect(screen.getByText("No income records found.")).toBeInTheDocument();
  expect(getIncome).toHaveBeenLastCalledWith(period, expect.anything(), { limit: 50, cursor: undefined });
  expect(getIncome).toHaveBeenCalledTimes(2);
});

test.each([
  [new Date(2026, 11, 31, 23, 59), "FY 2026 - 27"],
  [new Date(2027, 2, 31, 23, 59), "FY 2027 - 28"],
])("the financial year changes only in April when crossing midnight from %s", async (date, expected) => {
  jest.setSystemTime(date);
  renderPage();
  await settle();
  const selector = screen.getByRole("combobox", { name: "Select financial period" });
  expect(selector).toHaveDisplayValue("FY 2026 - 27");
  await crossMidnight();
  expect(selector).toHaveDisplayValue(expected);
  expect(selector).toHaveValue("financial_year");
});

test.each([0, 1, 2])("the financial year option uses the previous April for month index %i", async month => {
  jest.setSystemTime(new Date(2027, month, 15));
  renderPage();
  chooseMonthly();
  await settle();
  expect(screen.getByRole("combobox")).toHaveValue("current_month");
  expect(screen.getByRole("option", { name: "FY 2026 - 27" })).toHaveValue("financial_year");
});

test("quick reopen hides December while January requests are pending", async () => {
  const view = renderPage();
  chooseMonthly();
  await settle();
  view.unmount();
  jest.setSystemTime(january);
  renderPage();
  chooseMonthly();
  expect(screen.queryByText("Salary")).not.toBeInTheDocument();
  expect(screen.queryByText("156")).not.toBeInTheDocument();
  await settle();
  expectEmpty();
});

test.each(["focus", "pageshow", "visibilitychange"])("a suspended monthly view catches up on %s", async event => {
  renderPage();
  chooseMonthly();
  await settle();
  jest.setSystemTime(january);
  const target = event === "visibilitychange" ? document : window;
  fireEvent(target, new Event(event));
  await settle();
  expectEmpty();
  fireEvent(target, new Event(event));
  await settle();
  expect(getIncomeSummary.mock.calls.filter(([p]) => p === "current_month")).toHaveLength(2);
});

test("runway refreshes daily without resetting the financial year or fetching a closed list", async () => {
  jest.setSystemTime(new Date(2026, 11, 30, 23, 59));
  renderPage();
  await settle();
  expect(screen.getByText("157")).toBeInTheDocument();
  await crossMidnight();
  expect(screen.getByText("156")).toBeInTheDocument();
  expect(screen.getByText("Salary")).toBeInTheDocument();
  expect(getIncomeSummary).toHaveBeenCalledTimes(1);
  expect(getIncome).not.toHaveBeenCalled();
});

test("late December requests cannot overwrite January", async () => {
  let finish;
  getIncomeSummary.mockImplementation(period => {
    const old = dataFor(period).summary;
    if (period === "current_month" && old.periodStart === "2026-12") {
      return new Promise(resolve => { finish = () => resolve(old); });
    }
    return Promise.resolve(old);
  });
  renderPage();
  chooseMonthly();
  await settle();
  await crossMidnight();
  finish();
  await settle();
  expectEmpty();
});

test("a server still in December cannot supply January cards and recovers without edits", async () => {
  jest.setSystemTime(january);
  const old = dataFor("current_month", new Date(2026, 11, 31));
  renderPage();
  await settle();
  getIncomeSummary.mockResolvedValueOnce(old.summary);
  getIncomeInsights.mockResolvedValueOnce(old.panels);
  chooseMonthly();
  await settle();
  expect(screen.queryByText("Salary")).not.toBeInTheDocument();
  expect(screen.queryByText("156")).not.toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(5 * 60 * 1000); });
  await settle();
  expectEmpty();
});
