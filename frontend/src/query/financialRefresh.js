// Scheduled postings and other sessions can change data between local edits.
export const financialRefresh = {
  refetchInterval: 5 * 60 * 1000,
  refetchOnWindowFocus: true,
};
