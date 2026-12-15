import { QueryObserver, focusManager } from "@tanstack/react-query";
import { queryClient } from "./queryClient";
import { queryKeys } from "./queryKeys";
import { incomePeriod } from "../hooks/queries/incomePeriod";

const fiveMinutes = 300000;

afterEach(() => {
  queryClient.clear();
  focusManager.setFocused(undefined);
  jest.useRealTimers();
});

test.each([
  [queryKeys.budgets.history("2027-01"), {}],
  [queryKeys.charts.trend({ mode: "year" }), {}],
  [queryKeys.charts.pie({ mode: "comparison" }), {}],
  [queryKeys.charts.bar({ mode: "category", year: 2027 }), {}],
  [queryKeys.income.summary("financial_year", "2026-04"), incomePeriod("financial_year", "2027-01").options],
])("refreshes visible totals and stops on unmount for %j", async (queryKey, options) => {
  jest.useFakeTimers();
  const queryFn = jest.fn().mockResolvedValueOnce(75).mockResolvedValue(575);
  await queryClient.fetchQuery({ queryKey, queryFn });
  const observer = new QueryObserver(queryClient, { queryKey, queryFn, ...options });
  const stop = observer.subscribe(() => {});
  try {
    focusManager.setFocused(false);
    jest.advanceTimersByTime(fiveMinutes);
    expect(queryFn).toHaveBeenCalledTimes(1);
    focusManager.setFocused(true);
    queryClient.getQueryCache().onFocus();
    expect(queryFn).toHaveBeenCalledTimes(2);
    // Wait for the focus request without initiating another fetch.
    await observer.getCurrentQuery().promise;
    expect(observer.getCurrentResult().data).toBe(575);
    expect(queryFn).toHaveBeenCalledTimes(2);
    jest.advanceTimersByTime(fiveMinutes);
    expect(queryFn).toHaveBeenCalledTimes(3);
  } finally {
    stop();
  }
  jest.advanceTimersByTime(fiveMinutes);
  expect(queryFn).toHaveBeenCalledTimes(3);
});

test("unfiltered income sources and unrelated settings keep their cache policy", () => {
  for (const queryKey of [queryKeys.income.list(), queryKeys.notificationPreferences.all]) {
    const options = queryClient.defaultQueryOptions({ queryKey });
    expect(options.refetchInterval).toBeUndefined();
    expect(options.refetchOnWindowFocus).toBe(false);
  }
});
