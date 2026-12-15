import Header from "./Header";
import BudgetIntelligence from "./BudgetIntelligence";
import SpendingInsights from "./SpendingInsights";
import SpendingForecast from "./SpendingForecast";
import AnomalyInsights from "./AnomalyInsights";
import OverallInsight from "./OverallInsight";
import AiMonthlySummary from "./AiMonthlySummary";
import QueryState from "../common/QueryState";
import { useReport } from "../../hooks/useReport";
import { useCalendarMonth } from "../../hooks/useCalendarMonth";
import './Layout.css';

export default function MonthlyInsightPage () {
  const month = useCalendarMonth();
  const { data: report, isLoading, isError, refetch, waitingForMonth } = useReport(month);

  const isEmpty = !isLoading && !isError && !report;

  return (
    <div className="monthly-page-container">
      <QueryState
        isLoading={isLoading}
        isError={isError || waitingForMonth}
        isEmpty={isEmpty}
        onRetry={refetch}
        loadingLabel="Loading your monthly insights..."
        errorLabel={waitingForMonth
          ? "Waiting for this month's report. We'll check again automatically."
          : "We couldn't load your report. Please try again."}
        emptyLabel="No report data yet."
        emptyHint="Add some expenses to see insights here."
      >
        <div className="budget-analysis-parent-container">
          <Header summary={report?.summary ?? {}} />
          <BudgetIntelligence
            data={report?.budgets ?? {}}
            forecast={report?.forecast}
            report={report}
          />
          {/* Reuse the report for anomalies. */}
          <AnomalyInsights report={report} />
        </div>
        <SpendingInsights report={report} />
        {/* Budget Intelligence now shows the forecast. */}
        <SpendingForecast report={report} hide={true} />
        <OverallInsight report={report} hide={true} />
      </QueryState>
      {/* The opt-in summary loads independently of the report. */}
      {!waitingForMonth && <AiMonthlySummary key={month} />}
    </div>
  )
}
