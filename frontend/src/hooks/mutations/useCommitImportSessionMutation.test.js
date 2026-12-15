import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import api from "../../api/axios";
import { queryClient } from "../../query/queryClient";
import { queryKeys } from "../../query/queryKeys";
import { useReport } from "../useReport";
import { useExpensesQuery } from "../queries/useExpensesQuery";
import { useCommitImportSessionMutation } from "./useCommitImportSessionMutation";

jest.mock("../../api/axios", () => ({ get: jest.fn(), post: jest.fn() }));

function wrapper({ children }) {
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

afterEach(() => queryClient.clear());

async function commit(count = 1) {
  api.post.mockResolvedValueOnce({ data: { success: true, data: { committedCount: count } } });
  const { result } = renderHook(useCommitImportSessionMutation, { wrapper });
  await act(async () => {
    await result.current.mutateAsync("csv");
  });
  expect(api.post).toHaveBeenCalledWith("/api/imports/sessions/csv/commit");
}

test("returning to monthly insights immediately after import refetches a fresh report", async () => {
  api.get.mockResolvedValueOnce({ data: { summary: { totalSpent: 1000 } } });
  const { result: before, unmount } = renderHook(useReport, { wrapper });
  await waitFor(() => expect(before.current.data?.summary.totalSpent).toBe(1000));
  unmount();

  await commit();
  expect(api.get).toHaveBeenCalledTimes(1);
  api.get.mockResolvedValueOnce({ data: { summary: { totalSpent: 1250 } } });
  const { result: reopened } = renderHook(useReport, { wrapper });
  await waitFor(() => expect(reopened.current.data?.summary.totalSpent).toBe(1250));
  expect(api.get).toHaveBeenCalledTimes(2);
});

test("an open expense list refreshes once for the whole batch", async () => {
  api.get.mockResolvedValueOnce({ data: { data: [] } });
  const { result } = renderHook(() => useExpensesQuery(""), { wrapper });
  await waitFor(() => expect(result.current.data?.data).toEqual([]));
  api.get.mockResolvedValueOnce({ data: { data: [{ id: "row0" }, { id: "row1" }] } });
  await commit(2);
  await waitFor(() => expect(result.current.data.data).toHaveLength(2));
  expect(api.get).toHaveBeenCalledTimes(2);
});

const affected = [
  queryKeys.expenses.list({ mode: "custom", category: "Food" }),
  queryKeys.expenses.list({ mode: "search" }),
  queryKeys.budgets.all,
  queryKeys.budgets.category("2026-12"),
  queryKeys.reports.all,
  queryKeys.charts.bar({ mode: "category" }),
  queryKeys.charts.pie({ year: 2026 }),
  queryKeys.charts.trend({ year: 2026 }),
  queryKeys.charts.loggedYears(),
];
const session = [queryKeys.imports.detail("csv"), queryKeys.imports.list()];
const unrelated = [queryKeys.imports.detail("other"), queryKeys.income.list(), queryKeys.recurring.lists()];

function seedCache() {
  [...affected, ...session, ...unrelated].forEach((key) => queryClient.setQueryData(key, {}));
}

function invalidated(key) {
  return queryClient.getQueryState(key).isInvalidated;
}

test.each([0, 1])("refreshes the expected queries when committedCount is %i", async (count) => {
  seedCache();
  await commit(count);
  expect(session.filter(invalidated)).toEqual(session);
  expect(affected.filter(invalidated)).toEqual(count ? affected : []);
  expect(unrelated.filter(invalidated)).toEqual([]);
});

test.each([409, 500, null])("failed commit (HTTP %s) rejects without resubmitting the CSV", async (status) => {
  seedCache();
  const error = status ? { response: { status } } : new Error("connection lost");
  api.post.mockRejectedValueOnce(error);
  const { result } = renderHook(useCommitImportSessionMutation, { wrapper });
  await act(async () => {
    await expect(result.current.mutateAsync("csv")).rejects.toBe(error);
  });
  expect(api.post).toHaveBeenCalledTimes(1);
  // A server failure may follow a partial write. A rejected claim wrote nothing.
  expect(session.filter(invalidated)).toEqual(status === 409 ? [] : session);
  expect(affected.filter(invalidated)).toEqual(status === 409 ? [] : affected);
  expect(unrelated.filter(invalidated)).toEqual([]);
});
