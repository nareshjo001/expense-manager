import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { format } from "date-fns";
import { queryClient } from "../../../query/queryClient";
import { getCategoryBudgets, saveCategoryBudget, deleteCategoryBudget } from "../../../api/categoryBudgetApi";
import CategoryBudgets from "./CategoryBudgets";

jest.mock("../../../api/categoryBudgetApi", () => ({
  getCategoryBudgets: jest.fn(), saveCategoryBudget: jest.fn(), deleteCategoryBudget: jest.fn(),
}));

const dec = "2026-12";
const jan = "2027-01";
const show = () => render(<QueryClientProvider client={queryClient}><CategoryBudgets /></QueryClientProvider>);
const picker = () => screen.getByLabelText("Month");
const choose = value => fireEvent.change(picker(), { target: { value } });
const warning = () => screen.queryByText(/on pace to exceed/i);
const change = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function result(month, category = month === dec ? "Food" : "Travel") {
  const now = new Date();
  const current = format(now, "yyyy-MM");
  const active = month === current;
  const risk = active && now.getDate() !== 2;
  const categories = category ? [{
    id: month, category, status: "Safe", utilization: 20,
    amountMinor: 50000, spentMinor: 10000, remainingMinor: 40000,
    atRisk: risk, projectedSpentMinor: month > current ? null : (risk ? 310000 : 10000),
  }] : [];
  return { success: true, contractVersion: 1, data: {
    month, writable: month >= current, asOfDate: now.toISOString(), rolloverPolicy: "none",
    categories, unbudgetedCategories: [],
    totals: { totalBudgetMinor: category ? 100000 : null, allocatedMinor: category ? 50000 : 0,
      unallocatedMinor: category ? 50000 : null, unbudgetedSpentMinor: 0, overAllocated: false },
  } };
}

async function settle() {
  for (let i = 0; i < 4; i++) await act(async () => { jest.advanceTimersByTime(20); });
}
async function midnight() {
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  getCategoryBudgets.mockImplementation(async month => result(month));
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test("the default advances to an empty month and December reopens read-only", async () => {
  getCategoryBudgets.mockImplementation(async month => result(month, month === dec ? "Food" : null));
  show();
  await settle();
  expect(warning()).toBeInTheDocument();
  await midnight();
  expect(picker()).toHaveValue(jan);
  expect(screen.getByText("No category budgets set.")).toBeInTheDocument();
  expect(screen.queryByText("Food")).not.toBeInTheDocument();
  choose(dec);
  await settle();
  expect(screen.getByText(/December 2026 is read-only/i)).toBeInTheDocument();
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  expect(warning()).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^Food/i }));
  expect(screen.queryByRole("button", { name: /edit|delete/i })).not.toBeInTheDocument();
});

test.each(["focus", "pageshow", "visibilitychange"])("a suspended default view catches up on %s", async event => {
  show();
  await settle();
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  fireEvent(event === "visibilitychange" ? document : window, new Event(event));
  await settle();
  expect(picker()).toHaveValue(jan);
  expect(screen.getByText("Travel")).toBeInTheDocument();
  expect(getCategoryBudgets).toHaveBeenCalledTimes(2);
});

test("a preview is refreshed as a current month even after a quick reopen", async () => {
  const view = show();
  await settle();
  choose(jan);
  await settle();
  expect(warning()).not.toBeInTheDocument();
  view.unmount();
  await midnight();
  show();
  await settle();
  expect(picker()).toHaveValue(jan);
  expect(warning()).toHaveTextContent(/3,100/);
});

test("a manually chosen future month and draft stay selected as its projection changes", async () => {
  show();
  await settle();
  choose(jan);
  await settle();
  change("Category", "Books");
  change(/amount/i, "125");
  await midnight();
  expect(warning()).toBeInTheDocument();
  expect(screen.getByLabelText("Category")).toHaveValue("Books");
  expect(screen.getByLabelText(/amount/i)).toHaveValue(125);
  expect(saveCategoryBudget).not.toHaveBeenCalled();
});

test("a deliberately selected historical month stays selected", async () => {
  show();
  await settle();
  choose("2026-10");
  await settle();
  await midnight();
  expect(picker()).toHaveValue("2026-10");
  expect(screen.getByText(/October 2026 is read-only/i)).toBeInTheDocument();
});

test("an unsaved December amount remains visible and cannot be submitted for January", async () => {
  show();
  await settle();
  change("Category", "Books");
  change(/amount/i, "125.50");
  await midnight();
  expect(picker()).toHaveValue(dec);
  expect(screen.getByText(/December 2026 is read-only/i)).toBeInTheDocument();
  expect(screen.getByText(/unsaved/i)).toHaveTextContent(/Books.*125.50/);
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  expect(saveCategoryBudget).not.toHaveBeenCalled();
});

test("a pending delete confirmation does not follow the default into January", async () => {
  show();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /^Food/i }));
  fireEvent.click(screen.getByRole("button", { name: /delete food/i }));
  await midnight();
  expect(screen.queryByRole("button", { name: "Confirm" })).not.toBeInTheDocument();
  expect(screen.getByText("Travel")).toBeInTheDocument();
  expect(deleteCategoryBudget).not.toHaveBeenCalled();
});

test("a delayed preview cannot replace the current month's fresh projection", async () => {
  show();
  await settle();
  let finish;
  const preview = result(jan);
  getCategoryBudgets.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  choose(jan);
  await settle();
  await midnight();
  finish(preview);
  await settle();
  expect(warning()).toBeInTheDocument();
});

test("a late successful save from a preview cannot restore its old projection", async () => {
  show();
  await settle();
  choose(jan);
  await settle();
  let finish;
  const preview = result(jan);
  saveCategoryBudget.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  change("Category", "Books");
  change(/amount/i, "125");
  fireEvent.click(screen.getByRole("button", { name: /add budget/i }));
  await settle();
  await midnight();
  finish({ success: true, contractVersion: 1, data: { summary: preview.data } });
  await settle();
  expect(warning()).toBeInTheDocument();
  expect(saveCategoryBudget).toHaveBeenCalledWith({ month: jan, category: "Books", amount: "125" });
});

test("when the server still treats January as future, refresh its projection after it catches up", async () => {
  const preview = result(jan);
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  getCategoryBudgets.mockResolvedValueOnce(preview);
  show();
  await settle();
  expect(warning()).not.toBeInTheDocument();
  act(() => { jest.advanceTimersByTime(5 * 60000); });
  await settle();
  expect(warning()).toBeInTheDocument();
  expect(getCategoryBudgets).toHaveBeenCalledTimes(2);
  act(() => { jest.advanceTimersByTime(5 * 60000); });
  await settle();
  expect(getCategoryBudgets).toHaveBeenCalledTimes(3);
  expect(warning()).toBeInTheDocument();
});

test("a late December delete refreshes December without changing the January form", async () => {
  let finish;
  const old = result(dec, null);
  deleteCategoryBudget.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  show();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /^Food/i }));
  fireEvent.click(screen.getByRole("button", { name: /delete food/i }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
  await settle();
  await midnight();
  change("Category", "Books");
  finish({ success: true, contractVersion: 1, data: { summary: old.data } });
  await settle();
  expect(picker()).toHaveValue(jan);
  expect(screen.getByLabelText("Category")).toHaveValue("Books");
  expect(screen.queryByText(/deleted the food/i)).not.toBeInTheDocument();
  getCategoryBudgets.mockResolvedValueOnce(result(dec, null));
  choose(dec);
  await settle();
  expect(screen.getByText(/December 2026 is read-only/i)).toBeInTheDocument();
  expect(screen.getByText("No category budgets set.")).toBeInTheDocument();
});

test("an edit left open when December closes keeps the unsaved amount read-only", async () => {
  show();
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /^Food/i }));
  fireEvent.click(screen.getByRole("button", { name: /edit food/i }));
  change(/amount/i, "432.50");
  await midnight();
  expect(picker()).toHaveValue(dec);
  expect(screen.getByText(/unsaved/i)).toHaveTextContent(/Food.*432.50/);
  expect(screen.queryByRole("form")).not.toBeInTheDocument();
  expect(saveCategoryBudget).not.toHaveBeenCalled();
});

test("a new day refreshes an active projection without changing the selected month", async () => {
  jest.setSystemTime(new Date(2027, 0, 1, 23, 59));
  show();
  await settle();
  expect(warning()).toBeInTheDocument();
  await midnight();
  expect(warning()).not.toBeInTheDocument();
  expect(picker()).toHaveValue(jan);
});
