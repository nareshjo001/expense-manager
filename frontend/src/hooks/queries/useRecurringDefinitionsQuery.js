import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { listRecurringDefinitions } from "../../api/recurringApi";
import { expenseDependentKeys, invalidateExpenseQueries } from "../../query/invalidateExpenseQueries";
import { queryKeys } from "../../query/queryKeys";

export const useRecurringDefinitionsQuery = (options = {}) => {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: queryKeys.recurring.lists(),
    queryFn: ({ signal }) => listRecurringDefinitions(signal),
    refetchOnMount: "always",
    ...options,
  });

  // The server can post expenses while this view stays open.
  const definitions = query.data?.data;
  const seenPosting = useRef(null);
  useEffect(() => {
    if (!query.isEnabled || !Array.isArray(definitions)) return;
    const latest = definitions.reduce((max, item) =>
      Math.max(max, Date.parse(item.lastLoggedDate) || 0), 0);
    if (latest && latest !== seenPosting.current) {
      const olderCache = queryKey => client.getQueryCache().findAll({ queryKey })
        .some(entry => entry.state.dataUpdatedAt <= latest);
      if (seenPosting.current !== null || expenseDependentKeys.some(olderCache)) {
        invalidateExpenseQueries(client);
      }
    }
    seenPosting.current = latest;
  }, [client, definitions, query.isEnabled]);

  useEffect(() => {
    if (!query.isEnabled || !Array.isArray(definitions)) return;
    let nextDue = Infinity;
    for (const definition of definitions) {
      const due = Date.parse(definition.nextDueDate);
      if (definition.status === "active" && due < nextDue) nextDue = due;
    }
    if (!Number.isFinite(nextDue)) return;

    const checkPosting = () => {
      if (document.hidden || Date.now() < nextDue) return;
      client.refetchQueries(
        { queryKey: queryKeys.recurring.all, type: "active" },
        { cancelRefetch: false }
      );
    };
    const timer = setInterval(checkPosting, 5 * 60 * 1000);
    window.addEventListener("focus", checkPosting);
    window.addEventListener("pageshow", checkPosting);
    document.addEventListener("visibilitychange", checkPosting);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", checkPosting);
      window.removeEventListener("pageshow", checkPosting);
      document.removeEventListener("visibilitychange", checkPosting);
    };
  }, [client, definitions, query.isEnabled]);

  return query;
};

