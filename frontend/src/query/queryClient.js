import { QueryClient } from "@tanstack/react-query";
import { financialRefresh } from "./financialRefresh";
import { queryKeys } from "./queryKeys";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5,
      gcTime: 1000 * 60 * 30,
      retry: 1,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
    },
  },
});

// Restrict periodic refreshes to mounted queries.
queryClient.setQueryDefaults(queryKeys.charts.all, financialRefresh);
queryClient.setQueryDefaults(queryKeys.budgets.all, financialRefresh);
