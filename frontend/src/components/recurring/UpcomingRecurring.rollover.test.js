import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getUpcomingRecurring } from "../../api/recurringApi";
import UpcomingRecurring from "./UpcomingRecurring";

jest.mock("../../api/recurringApi", () => ({ getUpcomingRecurring: jest.fn() }));

const due = Date.parse("2027-01-01T00:00:00Z");
const day = 86400000;
const iso = ms => new Date(ms).toISOString();
let client;

// Model the server's inclusive due time and rolling one-day lookback.
function projection(times, now = Date.now()) {
  const data = times.filter(time => time >= now - day).map((time, i) => ({
    recurringId: String(i), expenseName: "Rent", expenseCategory: "Housing",
    expenseAmountMinor: 50000, dueDate: iso(time), dueCalendarDate: iso(time).slice(0, 10),
    overdue: time <= now,
  }));
  return {
    generatedAt: iso(now), window: { from: iso(now - day) }, data,
    summary: { count: data.length, definitionCount: times.length,
      totalMinor: 50000 * data.length, overdueCount: times.filter(time => time <= now).length },
  };
}

async function advance(ms) {
  await act(async () => { jest.advanceTimersByTime(ms); });
}
async function settle() {
  for (let i = 0; i < 4; i++) await advance(1);
}
async function show() {
  const view = render(<QueryClientProvider client={client}><UpcomingRecurring /></QueryClientProvider>);
  await settle();
  return view;
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(due - 60000);
  client = new QueryClient({ defaultOptions: { queries: {
    retry: false, staleTime: 300000, refetchOnWindowFocus: false,
  } } });
  getUpcomingRecurring.mockImplementation(async () => projection([due]));
});
afterEach(() => {
  cleanup();
  client.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

test.each([false, true])("a payment enters the window on time, existing rows %s", async populated => {
  const existing = populated ? [due + day] : [];
  getUpcomingRecurring.mockImplementation(async () => {
    const before = Date.now() < due;
    return {
      ...projection(before ? existing : [...existing, due + 92 * day]),
      nextEntryAt: before ? iso(due) : null,
    };
  });
  await show();
  expect(screen.queryAllByText("Rent")).toHaveLength(existing.length);
  await advance(due - Date.now() - 1);
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(1);
  await advance(1);
  await settle();
  expect(screen.getAllByText("Rent")).toHaveLength(existing.length + 1);
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(2);
});

test("one refresh updates simultaneous badges and warning, then schedules the next due time", async () => {
  getUpcomingRecurring.mockImplementation(async () => projection([due, due, due + 60000]));
  await show();
  await advance(due - Date.now() - 1);
  expect(screen.queryByText(/overdue/i)).toBeNull();
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(1);
  await advance(1);
  await settle();
  expect(screen.getAllByText("overdue")).toHaveLength(2);
  expect(screen.getByText("2 occurrences overdue.")).toBeInTheDocument();
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(2);
  await advance(due + 60000 - Date.now());
  await settle();
  expect(screen.getAllByText("overdue")).toHaveLength(3);
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(3);
});

test.each(["focus", "pageshow", "visibilitychange"])("rechecks a missed deadline on %s", async event => {
  await show();
  jest.setSystemTime(due + 60000);
  act(() => { (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event)); });
  await settle();
  expect(screen.getByText("overdue")).toBeInTheDocument();
  expect(screen.getByText("1 occurrence overdue.")).toBeInTheDocument();
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(2);
});

test("hides the old forecast while checking and respects an already posted occurrence", async () => {
  await show();
  let finish;
  getUpcomingRecurring.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await advance(60000);
  await settle();
  expect(screen.queryByText("Rent")).toBeNull();
  expect(screen.getByText(/Loading/)).toBeInTheDocument();
  finish(projection([due + 31 * day]));
  await settle();
  expect(screen.getByText(/February 2027/)).toBeInTheDocument();
  expect(screen.queryByText(/overdue/i)).toBeNull();
});

test("an overdue row leaves the inclusive lookback without repeatedly refreshing", async () => {
  jest.setSystemTime(due + day - 1000);
  await show();
  expect(screen.getByText("overdue")).toBeInTheDocument();
  await advance(due + day - Date.now());
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(1);
  await advance(1);
  await settle();
  expect(screen.queryByText("Rent")).toBeNull();
  await advance(day);
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(2);
});

test("a distant due time respects the browser timer limit and unmount cancels the timer", async () => {
  jest.setSystemTime(due - 31 * day);
  const view = await show();
  await advance(2147483647);
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(1);
  await advance(due - Date.now());
  await settle();
  expect(screen.getByText("overdue")).toBeInTheDocument();
  view.unmount();
  await advance(day + 1);
  expect(getUpcomingRecurring).toHaveBeenCalledTimes(2);
});

test("the server clock determines the wait even if the device clock runs ahead", async () => {
  jest.setSystemTime(due + 3600000);
  getUpcomingRecurring.mockImplementation(async () => projection([due], Date.now() - 3660000));
  await show();
  expect(screen.queryByText(/overdue/i)).toBeNull();
  await advance(59996);
  await settle();
  expect(screen.getByText("overdue")).toBeInTheDocument();
});