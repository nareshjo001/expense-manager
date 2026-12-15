import { useQuery } from "@tanstack/react-query";
import { getUpcomingRecurring } from "../../api/recurringApi";
import { queryKeys } from "../../query/queryKeys";
import { useQueryDeadline } from "./useQueryDeadline";

// Use server time for due instants.
function nextChangeDelay(payload) {
  const now = Date.parse(payload?.generatedAt);
  if (!Number.isFinite(now) || !Array.isArray(payload?.data)) return null;

  const from = Date.parse(payload.window?.from);
  // Even an empty list can gain an occurrence as the window advances.
  const entryDelay = Date.parse(payload.nextEntryAt) - now;
  let earliest = entryDelay > 0 ? entryDelay : Infinity;
  for (const occurrence of payload.data) {
    const due = Date.parse(occurrence.dueDate);
    const delay = due > now ? due - now : due - from + 1;
    if (delay > 0 && delay < earliest) earliest = delay;
  }
  return Number.isFinite(earliest) ? earliest : null;
}

export const useUpcomingRecurringQuery = (options = {}) => {
  const query = useQuery({
    queryKey: queryKeys.recurring.upcoming(),
    queryFn: ({ signal }) => getUpcomingRecurring(signal),
    refetchOnMount: "always",
    ...options,
  });

  return useQueryDeadline(query, query.isEnabled ? nextChangeDelay(query.data) : null);
};
