import React, { useState, useEffect } from 'react';
import '../ChartPage.css';
import { motion, AnimatePresence } from 'framer-motion';
import { PieChartWrapper } from '../../imports/chartsImport';
import icons from '../../imports/iconsImport';

import { useChartInsights } from '../../contexts/ai-contexts/ChartInsightsContext';
import InlineChartInsight from '../../insights/InlineChartInsight';
import QueryState from '../../common/QueryState';
import { usePieChartQuery } from '../../../hooks/queries/usePieChartQuery';
import { useReport } from '../../../hooks/useReport';
import { useCalendarMonth } from '../../../hooks/useCalendarMonth';

const buildBackendPieInsight = (report, show, viewBy) => {
    if (!report) return null;
    if (show !== 'distribution' || viewBy !== 'thismonth') return null;

    const pieFindings = report.insights?.chartFindings?.pie;
    if (!pieFindings || pieFindings.hasData !== true) return null;

    const top = report.categories?.monthly?.categoryDistribution?.[0];
    if (!top) return null;

    const { concentrationRatio } = pieFindings;

    if (concentrationRatio >= 0.35) {
        return {
            severity: 'HIGH',
            text: `A large share of spending was concentrated in ${top.category}, accounting for ${top.percentage}% of total spending.`,
        };
    }

    if (concentrationRatio >= 0.20) {
        return {
            severity: 'MEDIUM',
            text: `${top.category} was the largest spending category during this period at ${top.percentage}% of total spending.`,
        };
    }

    return {
        severity: 'LOW',
        text: 'Spending was fairly balanced across categories during this period.',
    };
};

const PieChartPage = ({ expenses }) => {
    const [show, setShow] = useState('');
    const [viewBy, setViewBy] = useState('thismonth');

    const { notifyChartFilterApplied, clearChartInsights, isChartInsightReady, chartInsightText } =  useChartInsights();
    const month = useCalendarMonth();
    const { data: report } = useReport(month);
    const pieChartQuery = usePieChartQuery(show, viewBy, month);

    useEffect(() => {
        clearChartInsights();
    }, [clearChartInsights, pieChartQuery.calendarPeriod]);

    const backendPieInsight = buildBackendPieInsight(report, show, viewBy);

    useEffect(() => {
        if (pieChartQuery.isPlaceholderData) return;
        if (pieChartQuery.data?.success && Array.isArray(pieChartQuery.data.data)) {
            if (buildBackendPieInsight(report, show, viewBy)) {
                return;
            }
            notifyChartFilterApplied(pieChartQuery.data.data, 'pie', show);
        }
    }, [pieChartQuery.data, pieChartQuery.isPlaceholderData, show, viewBy, report, notifyChartFilterApplied]);

    const chartData =
        pieChartQuery.data?.success && Array.isArray(pieChartQuery.data.data)
            ? pieChartQuery.data.data
            : [];

    const insight = backendPieInsight || (isChartInsightReady && chartInsightText);
    const showInsight = chartData.length > 0 && !pieChartQuery.isPlaceholderData;

    const handleShowChange = (e) => {
        setShow(e.target.value);
        setViewBy('thismonth');
        clearChartInsights();
    };

    const handleViewChange = (e) => {
        setViewBy(e.target.value);
        clearChartInsights();
    };

    const getHeaderDetails = (show) => {
        switch (show) {
            case 'distribution':
                return { title: 'Category-wise Breakdown', url: icons.categoryIcon };
            case 'count':
                return { title: 'Category-wise Expense Counts', url: icons.countIcon };
            case 'comparison':
                return { title: 'Monthly Budget Usage', url: icons.compareIcon };
            default:
                return { title: 'Visualize Your Expenses', url: icons.viewIcon };
        }
    };

    const { title, url } = getHeaderDetails(show);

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
                    {(show === 'distribution' || show === 'count') && (
                        <select
                            className="select-button filter-button"
                            value={viewBy}
                            onChange={handleViewChange}
                        >
                            <option value="thismonth">This Month</option>
                            <option value="thisyear">This Year</option>
                        </select>
                    )}

                    <select
                        className="select-button filter-button"
                        value={show}
                        onChange={handleShowChange}
                    >
                        <option value="">Show</option>
                        <option value="distribution">Expense Distribution</option>
                        <option value="count">Number of Expenses</option>
                        <option value="comparison">Budget vs Spent</option>
                    </select>
                </div>

                {/* Keep the previous chart visible during refresh. */}
                {pieChartQuery.isFetching && pieChartQuery.isPlaceholderData && (
                    <p className="chart-refreshing-indicator" role="status" aria-live="polite">
                        Updating chart&hellip;
                    </p>
                )}
            </div>

            {show === '' && (
                <p className="chart-empty-prompt" style={{ textAlign: 'center', fontSize: '20px' }}>
                    Select desirable filter to visualize!
                </p>
            )}

            {/* Show the empty state only after loading. */}
            {pieChartQuery.enabled && (
                <QueryState
                    isLoading={pieChartQuery.isLoading}
                    isError={pieChartQuery.isError}
                    isEmpty={!pieChartQuery.isLoading && !pieChartQuery.isError && chartData.length === 0}
                    onRetry={pieChartQuery.refetch}
                    loadingLabel="Loading your chart..."
                    errorLabel="We couldn't load this chart. Please try again."
                    emptyLabel="No expenses found for this filter."
                >
                    <AnimatePresence mode="wait">
                        <motion.div
                            key={show + '-' + viewBy}
                            initial={{ opacity: 0, y: 30 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -30 }}
                            transition={{ duration: 0.5 }}
                            className="chart-content"
                        >
                            <PieChartWrapper
                                data={chartData}
                                show={show}
                            />
                        </motion.div>
                    </AnimatePresence>
                </QueryState>
            )}
            {showInsight && insight && <InlineChartInsight item={insight} />}
        </div>
    );
}

export default PieChartPage;
