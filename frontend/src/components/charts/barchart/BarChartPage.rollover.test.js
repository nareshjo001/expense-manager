import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "../../../query/queryClient";
import api from "../../../api/axios";
import { ChartInsightsProvider } from "../../contexts/ai-contexts/ChartInsightsContext";
import BarChartPage from "./BarChartPage";

jest.mock("../../../api/axios", () => ({ get: jest.fn() }));
jest.mock("framer-motion", () => ({
  motion: { div: ({ children }) => <div>{children}</div> },
  AnimatePresence: ({ children }) => children,
}));
jest.mock("../../imports/chartsImport", () => ({
  ThemeContext: require("react").createContext({ theme: "light" }),
  BarChartWrapper: ({ data }) => <span>{data[0].category || data[0].month} {data[0].total}</span>,
}));
jest.mock("../../insights/InlineChartInsight", () => ({ item }) => <span>{item?.text}</span>);

const result = data => ({ data: { success: true, data } });
let categories;
function show(mode = "bycategory") {
  const view = render(<QueryClientProvider client={queryClient}>
    <ChartInsightsProvider><BarChartPage /></ChartInsightsProvider>
  </QueryClientProvider>);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: mode } });
  return view;
}
async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => { jest.advanceTimersByTime(20); });
}
async function midnight() {
  act(() => { jest.advanceTimersByTime(60000); });
  await settle();
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 31, 23, 59));
  categories = jest.fn(async (params = {}) => {
    if (params.month) return result([{ category: "Coffee", total: 120 }]);
    return result([params.year === "2027" ? { category: "Travel", total: 75 } : { category: "Food", total: 200 }]);
  });
  api.get.mockImplementation(async (url, options) => {
    if (url === "/report") return { data: {} };
    if (url === "/chart/barchartbycategory") return categories(options.params);
    if (url === "/chart/barchartbymonth") return result([{ month: "Dec", total: 120, budget: 500 }]);
    throw new Error(url);
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test("Current Year's Breakdown switches on New Year and stays current on immediate return", async () => {
  const { unmount } = show();
  await settle();
  expect(screen.getByText("Food 200")).toBeInTheDocument();
  await midnight();
  expect(screen.getByText("Travel 75")).toBeInTheDocument();
  expect(screen.queryByText("Food 200")).toBeNull();
  unmount();
  show();
  await settle();
  expect(screen.getByText("Travel 75")).toBeInTheDocument();
  expect(categories.mock.calls).toEqual([[{ year: "2026" }], [{ year: "2027" }]]);
});

test("waking into an empty year hides old bars and their insight during a slow request", async () => {
  show();
  await settle();
  expect(screen.getByText(/Keep tracking/)).toBeInTheDocument();
  let finish;
  categories.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  jest.setSystemTime(new Date(2027, 0, 1, 0, 1));
  act(() => { window.dispatchEvent(new Event("focus")); });
  await settle();
  expect(screen.queryByText("Food 200")).toBeNull();
  expect(screen.queryByText(/Keep tracking/)).toBeNull();
  expect(screen.getByText("Loading your chart...")).toBeInTheDocument();
  finish(result([]));
  await settle();
  expect(screen.getByText("No expenses found for this filter.")).toBeInTheDocument();
  expect(screen.queryByText(/Keep tracking/)).toBeNull();
});

test("an ordinary month change does not reload the annual categories", async () => {
  jest.setSystemTime(new Date(2026, 10, 30, 23, 59));
  show();
  await settle();
  await midnight();
  expect(categories).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Food 200")).toBeInTheDocument();
});

test("a specific month stays fixed and switching back loads the new year", async () => {
  show();
  await settle();
  fireEvent.click(screen.getByLabelText("View for specific month"));
  fireEvent.change(screen.getByLabelText("Select month"), { target: { value: "2026-12" } });
  await settle();
  await midnight();
  expect(screen.getByLabelText("Select month")).toHaveValue("2026-12");
  expect(screen.getByText("Coffee 120")).toBeInTheDocument();
  expect(categories).toHaveBeenLastCalledWith({ month: "2026-12" });
  fireEvent.click(screen.getByLabelText("View for specific month"));
  expect(screen.getByText("Updating chart…")).toBeInTheDocument();
  await settle();
  expect(screen.getByText("Travel 75")).toBeInTheDocument();
});

test("the monthly budget chart keeps its manually entered year", async () => {
  show("bymonth");
  fireEvent.change(screen.getByPlaceholderText("Year?"), { target: { value: "2026" } });
  await settle();
  await midnight();
  expect(screen.getByPlaceholderText("Year?")).toHaveValue(2026);
  expect(screen.getByText("Dec 120")).toBeInTheDocument();
  expect(categories).not.toHaveBeenCalled();
});