import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../../query/queryClient";
import api from "../../../api/axios";
import { ChartInsightsProvider } from "../../contexts/ai-contexts/ChartInsightsContext";
import PieChartPage from "./PieChartPage";

jest.mock("../../../api/axios", () => ({ get: jest.fn() }));
jest.mock("framer-motion", () => ({
  motion: { div: ({ children }) => <div>{children}</div> },
  AnimatePresence: ({ children }) => children,
}));
jest.mock("../../imports/chartsImport", () => ({
  PieChartWrapper: ({ data }) => data.map(row => <span key={row.category}>{row.category} {row.total}</span>),
}));
jest.mock("../../insights/InlineChartInsight", () => ({ item }) => <span>{item?.text}</span>);

let fetchPie;
function show(mode) {
  const view = render(<QueryClientProvider client={queryClient}>
    <ChartInsightsProvider><PieChartPage /></ChartInsightsProvider>
  </QueryClientProvider>);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: mode } });
  return view;
}
function chooseYear() {
  fireEvent.change(screen.getByDisplayValue("This Month"), { target: { value: "thisyear" } });
}
async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { jest.advanceTimersByTime(20); });
}
async function midnight() {
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
}
const result = data => ({ data: { success: true, data } });

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  fetchPie = jest.fn(async ({ type, month, year }) => {
    const january = month === "2027-01" || year === 2027;
    return result([{
      category: january ? "Travel" : "Food",
      total: type === "count" ? (january ? 1 : 2) : (january ? 75 : 200),
    }]);
  });
  api.get.mockImplementation(async (url, options) => {
    if (url === "/report") return { data: {
      metadata: { reportPeriod: { year: 2026, month: 12 } },
      insights: { chartFindings: { pie: { hasData: true, concentrationRatio: 1 } } },
      categories: { monthly: { categoryDistribution: [{ category: "Food", percentage: 100 }] } },
    } };
    if (url !== "/chart/getPieCategoryData" && url !== "/chart/getcomparisonforpie") throw new Error(url);
    return fetchPie(options.params);
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

const comparison = (remaining, spent) => result([
  { category: "Remaining", total: remaining }, { category: "Spent", total: spent },
]);

test.each([
  [10, "2026-12"], [11, "2027-01"],
])("Budget vs Spent refreshes after month index %i and on immediate return", async (m, expected) => {
  jest.setSystemTime(new Date(2026, m + 1, 0, 23, 59));
  fetchPie.mockResolvedValueOnce(comparison(300, 200)).mockResolvedValue(comparison(725, 75));
  const { unmount } = show("comparison");
  await settle();
  expect(screen.getByText("Remaining 300")).toBeInTheDocument();
  expect(screen.getByText("Spent 200")).toBeInTheDocument();
  await midnight();
  expect(fetchPie).toHaveBeenLastCalledWith({ month: expected });
  expect(screen.getByText("Remaining 725")).toBeInTheDocument();
  expect(screen.getByText("Spent 75")).toBeInTheDocument();
  unmount();
  show("comparison");
  await settle();
  expect(screen.getByText("Spent 75")).toBeInTheDocument();
  expect(fetchPie).toHaveBeenCalledTimes(2);
});

test("Budget vs Spent hides the old slices while waking up to a month without a budget", async () => {
  let finish;
  fetchPie.mockResolvedValueOnce(comparison(300, 200))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  show("comparison");
  await settle();
  expect(screen.getByText("Spent 200")).toBeInTheDocument();
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  act(() => { window.dispatchEvent(new Event("focus")); });
  await settle();
  expect(screen.queryByText("Spent 200")).toBeNull();
  expect(screen.queryByText("Remaining 300")).toBeNull();
  expect(screen.getByText("Loading your chart...")).toBeInTheDocument();
  finish(result([{ category: "Budget", total: 0 }, { category: "Spent", total: 0 }]));
  await settle();
  expect(screen.getByText("Budget 0")).toBeInTheDocument();
  expect(screen.getByText("Spent 0")).toBeInTheDocument();
});

test.each([
  ["distribution", false, "Food 200", "Travel 75"],
  ["count", false, "Food 2", "Travel 1"],
  ["distribution", true, "Food 200", "Travel 75"],
  ["count", true, "Food 2", "Travel 1"],
])("%s updates on New Year (annual %s) and stays current after reopening", async (mode, annual, oldText, newText) => {
  const { unmount } = show(mode);
  await settle();
  if (annual) { chooseYear(); await settle(); }
  expect(screen.getByText(oldText)).toBeInTheDocument();
  await midnight();
  expect(screen.getByText(newText)).toBeInTheDocument();
  expect(screen.queryByText(oldText)).toBeNull();
  expect(screen.queryByText(/concentrated in Food/)).toBeNull();
  unmount();
  show(mode);
  await settle();
  if (annual) { chooseYear(); await settle(); }
  expect(screen.getByText(newText)).toBeInTheDocument();
});

test("waking into an empty month removes the chart and insight even during a slow response", async () => {
  show("distribution");
  await settle();
  expect(screen.getByText(/concentrated in Food/)).toBeInTheDocument();
  let finish;
  fetchPie.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  act(() => { window.dispatchEvent(new Event("pageshow")); });
  await settle();
  expect(screen.queryByText(/Food/)).toBeNull();
  expect(screen.getByText("Loading your chart...")).toBeInTheDocument();
  finish(result([]));
  await settle();
  expect(screen.getByText("No expenses found for this filter.")).toBeInTheDocument();
  expect(screen.queryByText(/Food/)).toBeNull();
});

test("manual filter changes retain their preview and the year survives an ordinary month change", async () => {
  jest.setSystemTime(new Date(2026, 10, 30, 23, 59));
  show("count");
  await settle();
  chooseYear();
  expect(screen.getByText("Updating chart…")).toBeInTheDocument();
  expect(screen.getByText("Food 2")).toBeInTheDocument();
  await settle();
  await midnight();
  expect(fetchPie).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Food 2")).toBeInTheDocument();
});