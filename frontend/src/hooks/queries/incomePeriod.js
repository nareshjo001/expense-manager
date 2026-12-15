import { financialRefresh } from "../../query/financialRefresh";

export function financialYearStartYear(month) {
  const [year, monthNumber] = month.split("-").map(Number);
  return monthNumber >= 4 ? year : year - 1;
}

export function incomePeriod(period, month) {
  const start = period === "financial_year" ? `${financialYearStartYear(month)}-04` : month;

  // Check each page's period when available to avoid mixing months.
  const mismatch = response => response?.periodStart != null && response.periodStart !== start;
  const waiting = data => data?.pages ? data.pages.some(mismatch) : mismatch(data);
  return {
    start,
    options: {
      ...financialRefresh,
      refetchOnWindowFocus: query => waiting(query.state.data) ? "always" : true,
    },
    visible: query => waiting(query.data)
      ? { ...query, data: undefined, isLoading: !query.isError }
      : query,
  };
}
