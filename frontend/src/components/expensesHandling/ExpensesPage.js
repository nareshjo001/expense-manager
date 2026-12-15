import React, { useState, useEffect, useCallback, useRef } from 'react';
import { expenseTotalMinor, formatMoney } from "../../utils/money";
import { motion } from 'framer-motion';
import { parseISO } from 'date-fns';
import { useCalendarDay } from '../../hooks/useCalendarMonth';
import '../common/QueryState.css';

import { ExpenseItem, formatDateRange } from '../imports/expensesImport';

import { useExpensesQuery } from '../../hooks/queries/useExpensesQuery';
import { useInfiniteExpensesQuery } from '../../hooks/queries/useInfiniteExpensesQuery';
import { useIsMobile } from '../hooks/useIsMobile';
import { useModalA11y } from '../hooks/useModalA11y';

import { useExpenseInsights } from '../contexts/ai-contexts/ExpenseInsightsContext';
import InlineExpenseInsight from '../insights/InlineExpenseInsight'
import ExpenseFilterBar from './ExpenseFilterBar';
import { useSearchParams } from 'react-router-dom';

const INITIAL_VISIBLE_EXPENSES = 30;
const EXPENSE_RENDER_BATCH_SIZE = 25;

const emptySearchFilters = {
  nameContains: '',
  category: '',
  minAmount: '',
  maxAmount: '',
  isRecurring: '',
};

const KNOWN_FILTER_MODES = ['bycategory', 'custom'];
const KNOWN_PERIODS = ['thismonth', 'thisyear'];
const KNOWN_RECURRING_VALUES = ['true', 'false'];

const ExpensesPage = ({ onDelete, setIsEdit }) => {
  const [searchParams, setSearchParams] = useSearchParams();

  const [filter, setFilter] = useState(() => {
    const mode = searchParams.get('mode');
    return KNOWN_FILTER_MODES.includes(mode) ? mode : '';
  });
  const [period, setPeriod] = useState(() => {
    const value = searchParams.get('period');
    return KNOWN_PERIODS.includes(value) ? value : '';
  });
  const [startDate, setStartDate] = useState(() => searchParams.get('start') || '');
  const [endDate, setEndDate] = useState(() => searchParams.get('end') || '');
  const [searchFilters, setSearchFilters] = useState(() => {
    const recurring = searchParams.get('recurring');
    return {
      nameContains: searchParams.get('name') || '',
      category: searchParams.get('category') || '',
      minAmount: searchParams.get('min') || '',
      maxAmount: searchParams.get('max') || '',
      isRecurring: KNOWN_RECURRING_VALUES.includes(recurring) ? recurring : '',
    };
  });
  const [openMobileMenuId, setOpenMobileMenuId] = useState(null);
  const isMobile = useIsMobile();

  const {
    notifyInitialLoad,
    notifyFilterApplied,
    clearExpenseInsights,
    insightText,
    isInsightReady,
  } = useExpenseInsights();

  const [isFilterDropdownOpen, setIsFilterDropdownOpen] = useState(false);
  const filterDropdownRef = useRef(null);

  const handleFilterSelect = useCallback((nextFilter) => {
    setFilter(nextFilter);
    setPeriod('');
    setStartDate('');
    setEndDate('');
    setSearchFilters(emptySearchFilters);
    clearExpenseInsights();
    setIsFilterDropdownOpen(false);
  }, [clearExpenseInsights]);

  useEffect(() => {
    if (!isFilterDropdownOpen) return;
    const handleClickOutside = (e) => {
      if (filterDropdownRef.current && !filterDropdownRef.current.contains(e.target)) {
        setIsFilterDropdownOpen(false);
      }
    };
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        setIsFilterDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isFilterDropdownOpen]);

  const today = parseISO(useCalendarDay());
  const expensesQuery = useExpensesQuery(filter, period);

  // Only custom ranges use server pagination.
  const isCustomMode = filter === 'custom' && Boolean(startDate) && Boolean(endDate);

  const trimmedNameContains = searchFilters.nameContains.trim();
  const trimmedCategory = searchFilters.category.trim();
  const parsedMinAmount = searchFilters.minAmount === '' ? undefined : Number(searchFilters.minAmount);
  const parsedMaxAmount = searchFilters.maxAmount === '' ? undefined : Number(searchFilters.maxAmount);
  const activeSearchFilters = {
    nameContains: trimmedNameContains || undefined,
    category: trimmedCategory || undefined,
    minAmount: Number.isFinite(parsedMinAmount) ? parsedMinAmount : undefined,
    maxAmount: Number.isFinite(parsedMaxAmount) ? parsedMaxAmount : undefined,
    isRecurring: searchFilters.isRecurring === '' ? undefined : searchFilters.isRecurring === 'true',
  };

  const infiniteExpensesQuery = useInfiniteExpensesQuery(startDate, endDate, isCustomMode, activeSearchFilters);

  // Sync filters to the URL without feeding updates back into state.
  useEffect(() => {
    const nextParams = new URLSearchParams();

    if (filter) nextParams.set('mode', filter);
    if (filter === 'bycategory' && period) nextParams.set('period', period);

    if (filter === 'custom') {
      if (startDate) nextParams.set('start', startDate);
      if (endDate) nextParams.set('end', endDate);
      if (trimmedNameContains) nextParams.set('name', trimmedNameContains);
      if (trimmedCategory) nextParams.set('category', trimmedCategory);
      if (searchFilters.minAmount !== '') nextParams.set('min', searchFilters.minAmount);
      if (searchFilters.maxAmount !== '') nextParams.set('max', searchFilters.maxAmount);
      if (searchFilters.isRecurring !== '') nextParams.set('recurring', searchFilters.isRecurring);
    }

    setSearchParams(nextParams, { replace: true });
  }, [
    filter,
    period,
    startDate,
    endDate,
    trimmedNameContains,
    trimmedCategory,
    searchFilters.minAmount,
    searchFilters.maxAmount,
    searchFilters.isRecurring,
    setSearchParams,
  ]);

  const backendExpenses = isCustomMode
    ? (infiniteExpensesQuery.data?.pages ?? []).flatMap((page) => (page?.success ? page.data : []))
    : expensesQuery.data?.success ? expensesQuery.data.data : [];
  const loading = isCustomMode ? infiniteExpensesQuery.isLoading : expensesQuery.isLoading;
  const isExpensesError = isCustomMode ? infiniteExpensesQuery.isError : expensesQuery.isError;
  const refetchActiveExpenses = isCustomMode ? infiniteExpensesQuery.refetch : expensesQuery.refetch;
  const loadMoreRef = useRef(null);

  const customRangeDialogRef = useRef(null);
  const isCustomRangeOpen = filter === 'custom' && (!startDate || !endDate);
  useModalA11y(customRangeDialogRef, () => setFilter(''), isCustomRangeOpen);
  const [visibleExpenseCount, setVisibleExpenseCount] = useState(INITIAL_VISIBLE_EXPENSES);

  useEffect(() => {
    if (!expensesQuery.data?.success) return;

    if (filter === "") {
      notifyInitialLoad(expensesQuery.data.data, expensesQuery.data.previousData, expensesQuery.data.weeklyData);
    }

    if (filter === "bycategory" && period !== '') {
      notifyFilterApplied(expensesQuery.data.data, expensesQuery.data.pastThreeMonths, period);
    }
  }, [expensesQuery.data, filter, period, notifyInitialLoad, notifyFilterApplied]);

  let groupedExpenses = {};
  let totalMinor = 0;
  let categoryTotals = {};

  if (filter === '') {
    if (backendExpenses.length > 0) {
      groupedExpenses = { 'Last Week Expenses': backendExpenses };
      totalMinor = expenseTotalMinor(backendExpenses);
    }
  } else if (filter === 'bycategory') {
    if (backendExpenses && Object.keys(backendExpenses).length > 0 && period) {
      groupedExpenses = backendExpenses;
      categoryTotals = Object.entries(groupedExpenses).reduce((totals, [cat, exps]) => {
        totals[cat] = Array.isArray(exps) ? expenseTotalMinor(exps) : 0;
        return totals;
      }, {});
    }
  } else if (filter === 'custom') {
    if (backendExpenses.length > 0) {
      const label = formatDateRange(startDate, endDate);
      groupedExpenses = { [label]: backendExpenses };
      totalMinor = expenseTotalMinor(backendExpenses);
    }
  }

  const totalExpenseCount = Object.values(groupedExpenses).reduce(
    (count, groupList) => count + (Array.isArray(groupList) ? groupList.length : 0),
    0
  );
  const hasMoreExpenses = isCustomMode
    ? Boolean(infiniteExpensesQuery.hasNextPage)
    : visibleExpenseCount < totalExpenseCount;

  useEffect(() => {
    setVisibleExpenseCount(INITIAL_VISIBLE_EXPENSES);
  }, [filter, period, startDate, endDate, expensesQuery.dataUpdatedAt]);

  useEffect(() => {
    if (!isMobile) {
      setOpenMobileMenuId(null);
      return undefined;
    }

    if (!openMobileMenuId) return undefined;

    const closeOnOutsidePointerDown = (event) => {
      const target = event.target;
      if (target?.closest?.('.mobile-menu, .mobile-menu-btn')) return;

      setOpenMobileMenuId(null);
    };

    document.addEventListener('pointerdown', closeOnOutsidePointerDown);
    return () => document.removeEventListener('pointerdown', closeOnOutsidePointerDown);
  }, [isMobile, openMobileMenuId]);

  // The fade animation creates a stacking context.
  useEffect(() => {
    const mobileMenuIsOpen = isMobile && Boolean(openMobileMenuId);
    document.body.classList.toggle('mobile-expense-menu-open', mobileMenuIsOpen);

    return () => document.body.classList.remove('mobile-expense-menu-open');
  }, [isMobile, openMobileMenuId]);

  const revealMoreExpenses = useCallback(() => {
    if (isCustomMode) {
      if (!infiniteExpensesQuery.isFetchingNextPage) {
        infiniteExpensesQuery.fetchNextPage();
      }
      return;
    }
    setVisibleExpenseCount((current) => Math.min(current + EXPENSE_RENDER_BATCH_SIZE, totalExpenseCount));
  }, [isCustomMode, infiniteExpensesQuery, totalExpenseCount]);

  useEffect(() => {
    if (!hasMoreExpenses) return undefined;

    if (typeof window === 'undefined' || !('IntersectionObserver' in window)) {
      if (isCustomMode) {
        revealMoreExpenses();
      } else {
        setVisibleExpenseCount(totalExpenseCount);
      }
      return undefined;
    }

    const target = loadMoreRef.current;
    if (!target) return undefined;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) revealMoreExpenses();
      },
      { rootMargin: '900px 0px' }
    );

    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMoreExpenses, revealMoreExpenses, totalExpenseCount, isCustomMode]);

  let remainingVisibleExpenses = visibleExpenseCount;
  const visibleGroups = isCustomMode
    ? Object.entries(groupedExpenses).filter(([, groupList]) => Array.isArray(groupList) && groupList.length > 0)
    : Object.entries(groupedExpenses)
        .map(([category, groupList]) => {
          const visibleItems = Array.isArray(groupList)
            ? groupList.slice(0, Math.max(remainingVisibleExpenses, 0))
            : [];
          remainingVisibleExpenses -= visibleItems.length;
          return [category, visibleItems];
        })
        .filter(([, groupList]) => groupList.length > 0);

  return (
    <div className="expenses-page-container">
      <div className="header">
        {Object.keys(groupedExpenses).length !== 0 && <p className="big-screen" style={{ fontWeight: 450, fontSize: '20px' }}>Your Expenses</p>}
        <div className="select-group">
          {filter === 'bycategory' && (
            <select className="select-button filter-button" value={period} onChange={(e) => { setPeriod(e.target.value); clearExpenseInsights();}}>
              <option value="">View By</option>
              <option value="thismonth">This Month</option>
              <option value="thisyear">This Year</option>
            </select>
          )}
          <div className="custom-filter-dropdown-wrapper" ref={filterDropdownRef}>
            {/* Keep the native select in sync for accessibility. */}
            <select
              className="select-button filter-button custom-filter-native-select"
              value={filter}
              onChange={(e) => handleFilterSelect(e.target.value)}
              aria-label="Filter expenses by"
              tabIndex={-1}
            >
              <option value="">Filter By</option>
              <option value="bycategory">Category</option>
              <option value="custom">Custom</option>
            </select>

            <button
              type="button"
              className="select-button filter-button custom-filter-trigger"
              onClick={() => setIsFilterDropdownOpen((prev) => !prev)}
              aria-haspopup="listbox"
              aria-expanded={isFilterDropdownOpen}
              aria-label={`Filter By: ${filter === 'bycategory' ? 'Category' : filter === 'custom' ? 'Custom' : 'None'}`}
            >
              <span>{filter === 'bycategory' ? 'Category' : filter === 'custom' ? 'Custom' : 'Filter By'}</span>
            </button>

            {isFilterDropdownOpen && (
              <div className="custom-filter-dropdown-menu" role="listbox" aria-label="Filter options">
                <button
                  type="button"
                  role="option"
                  aria-selected={filter === ''}
                  className={`custom-filter-dropdown-item ${filter === '' ? 'active' : ''}`}
                  onClick={() => handleFilterSelect('')}
                >
                  Filter By
                </button>
                <button
                  type="button"
                  role="option"
                  aria-selected={filter === 'bycategory'}
                  className={`custom-filter-dropdown-item ${filter === 'bycategory' ? 'active' : ''}`}
                  onClick={() => handleFilterSelect('bycategory')}
                >
                  Category
                </button>
                <button
                  type="button"
                  role="option"
                  aria-selected={filter === 'custom'}
                  className={`custom-filter-dropdown-item ${filter === 'custom' ? 'active' : ''}`}
                  onClick={() => handleFilterSelect('custom')}
                >
                  Custom
                </button>
              </div>
            )}
          </div>
        </div>
        { Object.keys(groupedExpenses).length !== 0 && <p className="mobile-view">Your Expenses</p>}
      </div>

      {isInsightReady && (filter === 'custom' || totalExpenseCount > 0) && (
        <InlineExpenseInsight items={insightText} />
      )}

      {isCustomMode && (
        <ExpenseFilterBar
          filters={searchFilters}
          onChange={setSearchFilters}
          onClear={() => setSearchFilters(emptySearchFilters)}
        />
      )}

      {loading ? (
        <div className="loading-dots" role="status" aria-label="Loading expenses">
          <span></span><span></span><span></span>
        </div>
      ) : isExpensesError ? (
        <div className="query-state query-state-error" role="alert" aria-live="assertive">
          <p className="query-state-message">We couldn't load your expenses. Please try again.</p>
          <button
            type="button"
            className="query-state-retry"
            onClick={() => refetchActiveExpenses?.()}
          >
            Retry
          </button>
        </div>
      ) : Object.keys(groupedExpenses).length === 0 ? (
        <motion.p
          key="no-expenses"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.3 }}
          style={{ textAlign: 'center', fontWeight: 450, fontSize: '30px' }}
        >
          No Expenses
        </motion.p>
      ) : (
        <>
          {visibleGroups.map(([category, groupList]) => (
            <div key={category} className="expense-category">
              <h3>{category}</h3>
              <div>
                {Array.isArray(groupList) &&
                  groupList.map((exp) => {
                    const expenseId = String(exp._id || exp.id);
                    return (
                      <ExpenseItem
                        key={expenseId}
                        expense={exp}
                        today={today}
                        onDelete={onDelete}
                        setIsEdit={setIsEdit}
                        isMobileMenuOpen={isMobile && openMobileMenuId === expenseId}
                        onToggleMobileMenu={() => {
                          setOpenMobileMenuId((current) => current === expenseId ? null : expenseId);
                        }}
                        onCloseMobileMenu={() => setOpenMobileMenuId(null)}
                      />
                    );
                  })}
              </div>

              {filter === 'bycategory' && categoryTotals[category] !== undefined && (
                <div className="total-section">Total {formatMoney(null, categoryTotals[category])}</div>
              )}
              {(filter === '' || filter === 'custom') && (
                <div className="total-section" aria-live="polite" aria-atomic="true">
                  {isCustomMode && hasMoreExpenses ? `Subtotal (${totalExpenseCount} loaded)` : 'Total'} {formatMoney(null, totalMinor)}
                </div>
              )}
            </div>
          ))}
          {hasMoreExpenses && (
            <div ref={loadMoreRef} className="expense-load-more" role="status" aria-live="polite">
              Loading more expenses…
            </div>
          )}
        </>
      )}

      {filter === 'custom' && (!startDate || !endDate) && (
        <div className="box-overlay" onClick={() => setFilter('')}>
          <div
            className="custom-range-modal"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="custom-range-heading"
            ref={customRangeDialogRef}
            tabIndex={-1}
          >
            <p id="custom-range-heading">Choose the custom date range...</p>

            <div className="custom-modal-inputs">
              <input
                type="date"
                aria-label="Start date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />

              <input
                type="date"
                aria-label="End date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>

          </div>
        </div>
      )}
    </div>
  );
};

export default ExpensesPage;
