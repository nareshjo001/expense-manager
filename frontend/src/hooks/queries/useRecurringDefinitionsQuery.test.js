import React from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { listRecurringDefinitions } from "../../api/recurringApi";
import { queryKeys } from "../../query/queryKeys";
import { useRecurringDefinitionsQuery } from "./useRecurringDefinitionsQuery";

jest.mock("../../api/recurringApi", () => ({ listRecurringDefinitions: jest.fn() }));

const due = Date.parse("2027-01-01T00:00:00Z");
const feb = "2027-02-01T00:00:00.000Z";
let client, definition, projection;

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(due - 60000);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  definition = { status: "active", nextDueDate: new Date(due).toISOString() };
  listRecurringDefinitions.mockImplementation(async () => ({ success: true, data: [{ ...definition }] }));
  projection = jest.fn(async () => definition.nextDueDate);
});
afterEach(() => {
  cleanup();
  client.clear();
  jest.resetAllMocks();
  jest.useRealTimers();
});

async function settle(ms = 0) {
  await act(async () => { jest.advanceTimersByTime(ms); });
  await act(async () => { jest.advanceTimersByTime(1); });
}
async function open() {
  const view = renderHook(() => {
    const list = useRecurringDefinitionsQuery();
    const upcoming = useQuery({ queryKey: queryKeys.recurring.upcoming(), queryFn: projection });
    return [list.data?.data[0].nextDueDate, upcoming.data];
  }, { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await settle();
  return view;
}

test.each(["visibilitychange", "focus", "pageshow"])("both panels pick up a posting on %s", async event => {
  const view = await open();
  definition.nextDueDate = feb;
  jest.setSystemTime(due + 16 * 3600000);
  act(() => { (event === "visibilitychange" ? document : window).dispatchEvent(new Event(event)); });
  await settle();
  expect(view.result.current).toEqual([feb, feb]);
  expect(listRecurringDefinitions).toHaveBeenCalledTimes(2);
  expect(projection).toHaveBeenCalledTimes(2);
});

test("an open tab checks for posting after the due time and stops once advanced", async () => {
  const view = await open();
  await settle(6 * 60000);
  definition.nextDueDate = feb;
  await settle(5 * 60000);
  expect(view.result.current).toEqual([feb, feb]);
  const reads = projection.mock.calls.length;
  await settle(15 * 60000);
  expect(projection).toHaveBeenCalledTimes(reads);
});

test("only a newly logged payment invalidates cached spending and totals", async () => {
  const keys = [queryKeys.expenses, queryKeys.budgets, queryKeys.charts, queryKeys.reports]
    .map(group => [...group.all, "cached"]);
  keys.push(queryKeys.income.summary("financial_year", "2026-04"),
    queryKeys.income.insights("financial_year", "2027-01-01"));
  client.setQueryData(queryKeys.income.list(), { records: [] });
  const prime = () => keys.forEach(key => client.setQueryData(key, { total: 75 }));
  const stale = () => keys.map(key => client.getQueryState(key).isInvalidated);
  prime();
  await open();
  jest.setSystemTime(due + 60000);
  const focus = async () => {
    act(() => window.dispatchEvent(new Event("focus")));
    await settle();
  };
  await focus();
  expect(stale()).toEqual(keys.map(() => false));
  definition.lastLoggedDate = new Date(due + 1000).toISOString();
  definition.nextDueDate = feb;
  await focus();
  expect(stale()).toEqual(keys.map(() => true));
  expect(client.getQueryState(queryKeys.income.list()).isInvalidated).toBe(false);
  prime();
  await focus();
  expect(stale()).toEqual(keys.map(() => false));
});

test.each(["paused", "ended"])("does not poll a %s schedule", async status => {
  definition.status = status;
  await open();
  await settle(15 * 60000);
  act(() => window.dispatchEvent(new Event("focus")));
  await settle();
  expect(listRecurringDefinitions).toHaveBeenCalledTimes(1);
  expect(projection).toHaveBeenCalledTimes(1);
});
