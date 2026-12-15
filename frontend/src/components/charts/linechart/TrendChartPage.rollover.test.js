import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../../query/queryClient";
import { getReport } from "../../../api/reportApi";
import { getTrendChartByMonth } from "../../../api/chartApi";
import { ChartInsightsProvider } from "../../contexts/ai-contexts/ChartInsightsContext";
import TrendChartPage from "./TrendChartPage";

jest.mock("../../../api/reportApi", () => ({ getReport: jest.fn() }));
jest.mock("../../../api/chartApi", () => ({
  getLoggedYears: async () => ({ success: true, data: [2026] }),
  getTrendChartByMonth: jest.fn(),
}));
jest.mock("framer-motion", () => ({
  motion: { div: ({ children }) => <div>{children}</div> },
  AnimatePresence: ({ children }) => children,
}));
jest.mock("../../imports/chartsImport", () => ({
  ThemeContext: require("react").createContext({ theme: "light" }),
  TrendChartWrapper: ({ data }) => <span>{data[0].month} {data[0].total}</span>,
}));
jest.mock("../../insights/InlineChartInsight", () => ({ item }) => <span>{item?.text}</span>);

const report = (year, month, direction) => ({
  metadata: { reportPeriod: { year, month } },
  insights: { chartFindings: { line: { hasData: true, direction, volatility: 40 } } },
});
const november = report(2026, 11, "up");
const december = report(2026, 12, "down");

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { jest.advanceTimersByTime(20); });
}
async function show() {
  render(<QueryClientProvider client={queryClient}>
    <ChartInsightsProvider><TrendChartPage /></ChartInsightsProvider>
  </QueryClientProvider>);
  fireEvent.change(screen.getByDisplayValue("View By"), { target: { value: "bymonth" } });
  fireEvent.change(screen.getByPlaceholderText("Year ?"), { target: { value: "2026" } });
  await settle();
}
async function midnight() {
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
}
function expectSameChart(requests = 1) {
  expect(screen.getByPlaceholderText("Year ?")).toHaveValue(2026);
  expect(screen.getByText("Nov 200")).toBeInTheDocument();
  expect(getTrendChartByMonth).toHaveBeenCalledTimes(requests);
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 10, 30, 23, 59));
  getTrendChartByMonth.mockResolvedValue({ success: true, data: [{ month: "Nov", total: 200 }] });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test("the open chart replaces the monthly insight at midnight without reloading the plot", async () => {
  getReport.mockResolvedValueOnce(november).mockResolvedValue(december);
  await show();
  expect(screen.getByText(/trending upward/)).toBeInTheDocument();
  await midnight();
  expect(screen.getByText(/trending downward/)).toBeInTheDocument();
  expect(screen.queryByText(/trending upward/)).toBeNull();
  expect(getReport).toHaveBeenCalledTimes(2);
  expectSameChart();
});

test("a sleeping tab drops the old report while the next month's request is in flight", async () => {
  let finish;
  getReport.mockResolvedValueOnce(november)
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await show();
  expect(screen.getByText(/trending upward/)).toBeInTheDocument();
  jest.setSystemTime(new Date(2026, 11, 1, 0, 1));
  act(() => { window.dispatchEvent(new Event("focus")); });
  await settle();
  expect(screen.queryByText(/trending upward/)).toBeNull();
  expectSameChart();
  finish(december);
  await settle();
  expect(screen.getByText(/trending downward/)).toBeInTheDocument();
});

test("a late server month cannot restore the expired report and the scheduled retry recovers", async () => {
  getReport.mockResolvedValueOnce(november).mockResolvedValueOnce(november).mockResolvedValue(december);
  await show();
  await midnight();
  expect(screen.queryByText(/trending upward/)).toBeNull();
  act(() => { jest.advanceTimersByTime(300000); });
  await settle();
  expect(screen.getByText(/trending downward/)).toBeInTheDocument();
  expectSameChart(2);
});

test("after New Year the selected prior year uses its own chart insight", async () => {
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  getReport.mockResolvedValueOnce(december).mockResolvedValue(report(2027, 1, "up"));
  await show();
  expect(screen.getByText(/trending downward/)).toBeInTheDocument();
  await midnight();
  expect(screen.queryByText(/trending (upward|downward)/)).toBeNull();
  expect(screen.getByText(/Keep tracking/)).toBeInTheDocument();
  expectSameChart();
});

test("an ordinary midnight does not fetch the report again", async () => {
  jest.setSystemTime(new Date(2026, 10, 29, 23, 59));
  getReport.mockResolvedValue(november);
  await show();
  await midnight();
  expect(getReport).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/trending upward/)).toBeInTheDocument();
  expectSameChart();
});