import React, { useState, useContext, useEffect } from 'react';
import '../ChartPage.css';
import { motion, AnimatePresence } from 'framer-motion';

import {
  ThemeContext,
  BarChartWrapper
} from '../../imports/chartsImport';

import icons from '../../imports/iconsImport';

import { useChartInsights } from '../../contexts/ai-contexts/ChartInsightsContext';
import InlineChartInsight from '../../insights/InlineChartInsight';
import QueryState from '../../common/QueryState';
import { useBarChartQuery } from '../../../hooks/queries/useBarChartQuery';
import { useReport } from '../../../hooks/useReport';
import { useCalendarMonth } from '../../../hooks/useCalendarMonth';

const BarChartPage = ({ expenses }) => {
  const { theme } = useContext(ThemeContext);
  const { notifyChartFilterApplied, clearChartInsights, isChartInsightReady, chartInsightText } =  useChartInsights();
  const currentYearMonth = useCalendarMonth();
  const currentYear = currentYearMonth.slice(0, 4);
  const { data: report } = useReport(currentYearMonth);

  const [viewBy, setViewBy] = useState('');
  const [selectedYear, setSelectedYear] = useState('');
  const [month, setMonth] = useState('');
  const [specificMonth, setSpecificMonth] = useState(false);
  const [backendInsight, setBackendInsight] = useState(null);

  useEffect(() => {
    clearChartInsights();
    setBackendInsight(null);
  }, [clearChartInsights, currentYear]);

  const barChartQuery = useBarChartQuery(viewBy, month, specificMonth, selectedYear, currentYear);

  useEffect(() => {
    if (barChartQuery.isPlaceholderData || !(barChartQuery.data?.success && Array.isArray(barChartQuery.data.data))) {
      return;
    }

    const isCurrentMonthCategoryView =
      viewBy === 'bycategory' && specificMonth === true && month === currentYearMonth;

    if (isCurrentMonthCategoryView) {
      const barFindings = report?.insights?.chartFindings?.bar;

      if (barFindings?.hasData === true) {
        const { concentrationRatio } = barFindings;
        const top = report?.categories?.monthly?.categoryDistribution?.[0];

        // A concentration ratio can exist without a top category.
        if (top) {
          let insight;
          if (concentrationRatio >= 0.70) {
            insight = {
              severity: 'HIGH',
              text: `A large share of spending was concentrated in ${top.category}, accounting for ${top.percentage}% of the total.`,
            };
          } else if (concentrationRatio >= 0.50) {
            insight = {
              severity: 'MEDIUM',
              text: `${top.category} was the largest spending category during this period at ${top.percentage}% of total spending.`,
            };
          } else {
            insight = {
              severity: 'LOW',
              text: 'Spending was fairly balanced across categories during this period.',
            };
          }

          setBackendInsight(insight);
          return;
        }
      }
    }

    setBackendInsight(null);
    notifyChartFilterApplied(barChartQuery.data.data, 'bar', viewBy);
  }, [barChartQuery.data, barChartQuery.isPlaceholderData, viewBy, specificMonth, month, currentYearMonth, report, notifyChartFilterApplied]);

  const data =
    barChartQuery.data?.success && Array.isArray(barChartQuery.data.data)
      ? barChartQuery.data.data
      : [];

  const handleViewChange = (e) => {
    const newView = e.target.value;
    setViewBy(newView);
    setSelectedYear('');
    setMonth('');
    setSpecificMonth(false);

    clearChartInsights();
    setBackendInsight(null);
  };

  const shouldRenderChart = data.length > 0;

  const getHeaderDetails = (viewBy) => {
    switch (viewBy) {
      case 'bymonth':
        return { title: 'Monthly Budget vs Spending', url: icons.monthIcon };
      case 'bycategory':
        return { title: 'Category-wise Breakdown', url: icons.categoryIcon };
      default:
        return { title: 'Visualize Your Expenses', url: icons.viewIcon };
    }
  };

  const { title, url } = getHeaderDetails(viewBy);
 
  return (
    <div className="chart-container">
      <div className="chart-header">
        <motion.div
          key={viewBy}
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          transition={{ duration: 0.4, ease: 'easeOut' }}
          className="text-center mb-6"
        >
          <div className="heading">
            <img src={url} className="chart-icon-button" alt="Icon" />
            <h1 className="text-2xl font-bold text-[var(--text-color)]">{title}</h1>
          </div>
        </motion.div>

        <div className="chart-filters">
          {viewBy === 'bycategory' && specificMonth && (
            <input
              type="month"
              className="select-button filter-button"
              aria-label="Select month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
            />
          )}

          {viewBy === 'bymonth' && (
            <input
              type="number"
              className="select-button filter-button"
              value={selectedYear}
              onChange={(e) => setSelectedYear(e.target.value)}
              placeholder="Year?"
              min="2025"
              max="2030"
            />
          )}

          <select
            className="select-button filter-button"
            value={viewBy}
            onChange={handleViewChange}
          >
            <option value="">View By</option>
            <option value="bymonth">Month</option>
            <option value="bycategory">Category</option>
          </select>
        </div>
      </div>

      {/* Keep the previous chart visible during refresh. */}
      {barChartQuery.isFetching && barChartQuery.isPlaceholderData && (
        <p className="chart-refreshing-indicator" role="status" aria-live="polite">
          Updating chart&hellip;
        </p>
      )}

      {viewBy === 'bycategory' && (
        <div className="compare-by-year">
          <input
            type="checkbox"
            name="compare-by-year"
            id="compare-checkbox"
            onChange= {(e) => {
              const checked = e.target.checked;
              setSpecificMonth(checked);

              clearChartInsights();
              setBackendInsight(null);
            }}
          />
          <label htmlFor="compare-checkbox">View for specific month</label>
        </div>
      )}

      {viewBy === '' && (
        <p className="chart-empty-prompt" style={{ textAlign: 'center', fontSize: '20px' }}>
          Select desirable filter to visualize!
        </p>
      )}

      {viewBy === 'bycategory' && !specificMonth && (
        <p style={{ textAlign: 'center', fontSize: '15px', marginBottom: '8px' }}>
          Current Year's Breakdown
        </p>
      )}

      {/* Show the empty state only after loading. */}
      {barChartQuery.enabled && (
        <QueryState
          isLoading={barChartQuery.isLoading}
          isError={barChartQuery.isError}
          isEmpty={!barChartQuery.isLoading && !barChartQuery.isError && !shouldRenderChart}
          onRetry={barChartQuery.refetch}
          loadingLabel="Loading your chart..."
          errorLabel="We couldn't load this chart. Please try again."
          emptyLabel="No expenses found for this filter."
        >
          <AnimatePresence mode="wait">
            {shouldRenderChart && (
              <motion.div
                key={`${viewBy}-${specificMonth}-${selectedYear}`}
                initial={{ opacity: 0, y: 30 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -30 }}
                transition={{ duration: 0.5 }}
                className="chart-content"
              >
                <BarChartWrapper
                  data={data}
                  xKey={viewBy === 'bymonth' ? 'month' : 'category'}
                  barKey="total"
                  secondBarKey={viewBy === 'bymonth' ? 'budget' : null}
                  showDoubleBar={viewBy === 'bymonth'}
                  theme={theme}
                />
              </motion.div>
            )}
          </AnimatePresence>
        </QueryState>
      )}
      {shouldRenderChart && !barChartQuery.isPlaceholderData && (
        backendInsight
          ? <InlineChartInsight item={backendInsight} />
          : (isChartInsightReady && <InlineChartInsight item={chartInsightText} />)
      )}
    </div>
  );
};

export default BarChartPage;
