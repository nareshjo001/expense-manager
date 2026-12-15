import React, { useCallback, useEffect, useId, useLayoutEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { format } from 'date-fns';
import './CategoryBudgets.css';
import './CategoryBudgetsEmpty.css';
import './CategoryBudgetsList.css';
import '../../common/QueryState.css';
import QueryState from '../../common/QueryState';
import { formatMinor, formatMoneyApprox } from '../../../utils/money';
import { useCategoryBudgetsQuery } from '../../../hooks/queries/useCategoryBudgetsQuery';
import { useCalendarDay } from '../../../hooks/useCalendarMonth';
import { useSaveCategoryBudgetMutation } from '../../../hooks/mutations/useSaveCategoryBudgetMutation';
import { useDeleteCategoryBudgetMutation } from '../../../hooks/mutations/useDeleteCategoryBudgetMutation';
import {
  FaWallet,
  FaCoins,
  FaChartPie,
  FaChartLine,
  FaChartBar,
  FaUtensils,
  FaPlane,
  FaGamepad,
  FaShoppingCart,
  FaReceipt,
  FaPlus,
  FaCalendarAlt,
  FaChevronDown,
  FaChevronRight,
} from 'react-icons/fa';

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
// The legacy fallback category cannot receive a budget.
const RESERVED_CATEGORY = 'Uncategorized';

const STATUS_CLASS = {
  Safe: 'safe',
  Warning: 'warning',
  Critical: 'critical',
  Overspent: 'overspent',
};

const STATUS_LABEL = {
  Safe: 'On track',
  Warning: 'Warning',
  Critical: 'Critical',
  Overspent: 'Overspent',
};

const MAX_VISIBLE_ROWS = 4;

const useVisibleRowCap = (listRef, deps, openRowClass) => {
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return undefined;

    // Avoid layout loops by writing only changed heights.
    const setMaxHeight = (value) => {
      if (list.style.maxHeight !== value) list.style.maxHeight = value;
    };

    const fit = () => {
      const rows = Array.from(list.children);
      if (rows.length <= MAX_VISIBLE_ROWS) {
        setMaxHeight('none');
        return null;
      }
      const openIndex = openRowClass
        ? rows.findIndex((row) => row.classList.contains(openRowClass))
        : -1;
      const start = openIndex >= MAX_VISIBLE_ROWS ? openIndex - MAX_VISIBLE_ROWS + 1 : 0;
      const top = rows[start].getBoundingClientRect().top;
      const bottom = rows[start + MAX_VISIBLE_ROWS - 1].getBoundingClientRect().bottom;
      const style = window.getComputedStyle(list);
      const height = bottom - top
        + (parseFloat(style.paddingTop) || 0)
        + (parseFloat(style.paddingBottom) || 0);
      setMaxHeight(height > 0 ? `${Math.ceil(height)}px` : '');
      return openIndex >= 0 ? rows[openIndex] : null;
    };

    const openRow = fit();
    if (openRow) {
      const listBox = list.getBoundingClientRect();
      const rowBox = openRow.getBoundingClientRect();
      if (rowBox.bottom > listBox.bottom) list.scrollTop += rowBox.bottom - listBox.bottom;
      else if (rowBox.top < listBox.top) list.scrollTop -= listBox.top - rowBox.top;
    }

    if (typeof ResizeObserver === 'undefined') return undefined;
    // Defer layout writes until the next frame.
    let frame = 0;
    const observer = new ResizeObserver(() => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        fit();
      });
    });
    Array.from(list.children).forEach((row) => observer.observe(row));
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
};

const ERROR_MESSAGES = {
  CATEGORY_BUDGET_EXCEEDS_TOTAL:
    'This would allocate more than your monthly total budget. Lower this amount, reduce another category, or raise the total budget.',
  TOO_MANY_CATEGORY_BUDGETS:
    "You've reached the maximum number of category budgets for this month. Remove one before adding another.",
  MONTH_NOT_WRITABLE:
    'This month is read-only, so its category budgets can no longer be changed.',
  RESERVED_CATEGORY:
    '"Uncategorized" can\'t have a budget. Choose a specific category.',
  INVALID_CATEGORY: 'Enter a category name (up to 50 characters).',
  INVALID_AMOUNT:
    'Enter an amount greater than zero, with at most 2 decimal places.',
  AMOUNT_OUT_OF_RANGE: 'That amount is too large for a category budget.',
  INVALID_MONTH: 'Choose a valid month.',
  CATEGORY_BUDGET_NOT_FOUND:
    'That category budget no longer exists. The list has been refreshed.',
  INVALID_ID:
    'That category budget no longer exists. The list has been refreshed.',
};

const currentMonthKey = () => format(new Date(), 'yyyy-MM');

const monthLabel = (monthKey) => {
  if (!monthKey || !MONTH_PATTERN.test(monthKey)) return '';
  const [year, month] = monthKey.split('-').map(Number);
  return format(new Date(year, month - 1, 1), 'MMMM yyyy');
};

const monthHeaderDisplay = (monthKey) => {
  if (!monthKey || !MONTH_PATTERN.test(monthKey)) return '';
  const [year, month] = monthKey.split('-').map(Number);
  return format(new Date(year, month - 1, 1), 'MMMM , yyyy');
};

const minorToInputValue = (minor) => {
  const rupees = Math.trunc(minor / 100);
  const paise = String(Math.abs(minor % 100)).padStart(2, '0');
  return `${rupees}.${paise}`;
};

const formatPercent = (value) =>
  `${Number(value).toLocaleString('en-IN', { maximumFractionDigits: 1 })}%`;

const describeError = (error) => {
  const response = error?.response;
  if (!response) {
    if (error && error.success === false) {
      return {
        message: ERROR_MESSAGES[error.errorCode] ?? error.message ?? "Couldn't save the category budget.",
        field: error.field,
      };
    }
    return { message: "Couldn't reach the server. Check your connection and try again." };
  }
  if (response.status === 401 || response.status === 429) return null;
  const body = response.data ?? {};
  return {
    message:
      ERROR_MESSAGES[body.errorCode] ??
      body.message ??
      'Something went wrong. Please try again.',
    field: body.field,
  };
};

const EMPTY_FORM = { category: '', amount: '' };
const NOTICE_DURATION_MS = 4000;

const categoryVisual = (category) => {
  const value = (category || '').toLowerCase();
  if (value.includes('bill')) return [FaReceipt, 'bills'];
  if (value.includes('food')) return [FaUtensils, 'food'];
  if (value.includes('entertain')) return [FaGamepad, 'play'];
  if (value.includes('essential') || value.includes('shop')) return [FaShoppingCart, 'shop'];
  if (value.includes('travel')) return [FaPlane, 'travel'];
  return [FaWallet, 'default'];
};

const CardCornerWave = ({ tone = 'pink' }) => (
  <div className={`category-budgets-card-wave category-budgets-card-wave--${tone}`} aria-hidden="true">
    <svg viewBox="0 0 140 80" fill="none" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M0 80 C35 70, 60 52, 90 56 C115 60, 128 35, 140 18 L140 80 Z"
        fill="currentColor"
      />
    </svg>
  </div>
);

const EmptyCategoryBudgetsArt = () => (
  <div className="category-budgets-empty-art-container" aria-hidden="true">
    <svg
      viewBox="0 0 340 220"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="category-budgets-empty-svg"
    >
      <defs>
        <radialGradient id="cb-empty-glow" cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="var(--cb-empty-glow-start, #fce7f3)" stopOpacity="0.85" />
          <stop offset="60%" stopColor="var(--cb-empty-glow-mid, #fdf2f8)" stopOpacity="0.5" />
          <stop offset="100%" stopColor="var(--cb-empty-glow-end, #fdf2f8)" stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Background glow */}
      <ellipse cx="140" cy="115" rx="85" ry="55" fill="url(#cb-empty-glow)" />
      <ellipse cx="200" cy="125" rx="75" ry="50" fill="url(#cb-empty-glow)" />
      <ellipse cx="170" cy="120" rx="95" ry="55" fill="url(#cb-empty-glow)" />

      {/* Accent rays */}
      <path
        d="M236 44 L240 34"
        stroke="var(--cb-empty-accent, #db2777)"
        strokeWidth="3.5"
        strokeLinecap="round"
      />
      <path
        d="M246 52 L256 46"
        stroke="var(--cb-empty-accent, #db2777)"
        strokeWidth="3.5"
        strokeLinecap="round"
      />

      {/* Clipboard */}
      <rect
        x="105"
        y="48"
        width="130"
        height="142"
        rx="16"
        fill="var(--cb-empty-board-bg, #ffffff)"
        stroke="var(--cb-empty-accent, #db2777)"
        strokeWidth="5.5"
      />

      {/* Clip */}
      <rect
        x="138"
        y="42"
        width="64"
        height="18"
        rx="7"
        fill="var(--cb-empty-accent, #db2777)"
      />
      <path
        d="M158 44 C158 35 163 32 170 32 C177 32 182 35 182 44 Z"
        fill="var(--cb-empty-accent, #db2777)"
      />
      <circle cx="170" cy="40" r="4" fill="var(--cb-empty-board-bg, #ffffff)" />

      {/* Checklist */}
      <circle cx="135" cy="85" r="5.5" fill="var(--cb-empty-bullet, #f472b6)" />
      <rect x="150" y="80.5" width="68" height="9" rx="4.5" fill="var(--cb-empty-line, #fbcfe8)" />

      <circle cx="135" cy="115" r="5.5" fill="var(--cb-empty-bullet, #f472b6)" />
      <rect x="150" y="110.5" width="68" height="9" rx="4.5" fill="var(--cb-empty-line, #fbcfe8)" />

      <circle cx="135" cy="145" r="5.5" fill="var(--cb-empty-bullet, #f472b6)" />
      <rect x="150" y="140.5" width="48" height="9" rx="4.5" fill="var(--cb-empty-line, #fbcfe8)" />

      {/* Add badge */}
      <circle cx="235" cy="172" r="26" fill="var(--cb-empty-accent, #db2777)" />
      <path
        d="M235 160 V184 M223 172 H247"
        stroke="#ffffff"
        strokeWidth="4.5"
        strokeLinecap="round"
      />
    </svg>
  </div>
);

const CategoryBudgetRow = ({
  row,
  writable,
  isExpanded,
  detailId,
  onToggle,
  isConfirmingDelete,
  isDeleting,
  onEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}) => {
  const [CategoryIcon, categoryTone] = categoryVisual(row.category);
  const statusClass = STATUS_CLASS[row.status] ?? 'safe';
  const statusLabel = STATUS_LABEL[row.status] ?? row.status;
  const barValue = Math.max(0, Math.min(Number(row.utilization) || 0, 100));
  const isOver = row.remainingMinor < 0;

  return (
    <li
      className={`category-budget-row category-budget-row--${statusClass}${isExpanded ? ' category-budget-row--expanded' : ''}`}
    >
      <button
        type="button"
        className="category-budget-summary"
        aria-expanded={isExpanded}
        aria-controls={detailId}
        onClick={() => onToggle(row.id)}
      >
        <span className={`category-budget-icon category-budget-icon--${categoryTone}`}>
          <CategoryIcon aria-hidden="true" />
        </span>
        <span className="category-budget-summary-text">
          <span className="category-budget-name">{row.category}</span>
          <span className="category-budget-summary-amounts">
            <span className="category-budget-summary-spent">
              <span className="category-budget-summary-amount-full">{formatMinor(row.spentMinor)}</span>
              <span className="category-budget-summary-amount-whole" aria-hidden="true">
                {formatMoneyApprox(undefined, row.spentMinor)}
              </span>
            </span>
            {' spent of '}
            <span className="category-budget-summary-budget">
              <span className="category-budget-summary-amount-full">{formatMinor(row.amountMinor)}</span>
              <span className="category-budget-summary-amount-whole" aria-hidden="true">
                {formatMoneyApprox(undefined, row.amountMinor)}
              </span>
            </span>
          </span>
        </span>
        <span className={`category-budget-status category-budget-status--${statusClass}`}>
          {statusLabel}
        </span>
        <span className="category-budget-chevron" aria-hidden="true">
          {isExpanded ? <FaChevronDown /> : <FaChevronRight />}
        </span>
      </button>

      <div
        id={detailId}
        className="category-budget-detail"
        aria-hidden={!isExpanded}
        inert={!isExpanded}
      >
        <div className="category-budget-detail-content">
          <div
          className="category-budget-progress"
          role="progressbar"
          aria-label={`${row.category} budget used`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={barValue}
          aria-valuetext={`${formatPercent(row.utilization)} used, ${row.status}`}
          >
            <div
              className={`category-budget-progress-fill category-budget-progress-fill--${statusClass}`}
              style={{ width: `${barValue}%` }}
            />
          </div>

          <dl className="category-budget-figures">
            <div>
              <dt>Budget</dt>
              <dd>{formatMinor(row.amountMinor)}</dd>
            </div>
            <div>
              <dt>Spent</dt>
              <dd>
                {formatMinor(row.spentMinor)} ({formatPercent(row.utilization)})
              </dd>
            </div>
            <div>
              <dt>{isOver ? 'Over by' : 'Remaining'}</dt>
              <dd className={isOver ? 'category-budget-over' : undefined}>
                {formatMinor(Math.abs(row.remainingMinor))}
              </dd>
            </div>
          </dl>

          {writable && row.atRisk && (
            <p className="category-budget-at-risk">
              On pace to exceed this budget
              {typeof row.projectedSpentMinor === 'number' &&
                ` (projected ${formatMinor(row.projectedSpentMinor)} by month end)`}
              .
            </p>
          )}

          {writable && !isConfirmingDelete && (
            <div className="category-budget-actions">
              <button
                type="button"
                className="category-budget-button"
                onClick={() => onEdit(row)}
                aria-label={`Edit ${row.category} budget`}
              >
                Edit
              </button>
              <button
                type="button"
                className="category-budget-button category-budget-button--danger"
                onClick={() => onRequestDelete(row.id)}
                aria-label={`Delete ${row.category} budget`}
              >
                Delete
              </button>
            </div>
          )}

          {writable && isConfirmingDelete && (
            <div className="category-budget-confirm" role="group" aria-label={`Confirm deleting ${row.category} budget`}>
              <span>Delete the {row.category} budget?</span>
              <button
                type="button"
                className="category-budget-button category-budget-button--danger"
                onClick={() => onConfirmDelete(row)}
                disabled={isDeleting}
              >
                {isDeleting ? 'Deleting...' : 'Confirm'}
              </button>
              <button
                type="button"
                className="category-budget-button"
                onClick={onCancelDelete}
                disabled={isDeleting}
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>
    </li>
  );
};

const CategoryBudgets = () => {
  const idPrefix = useId();
  const monthInputId = `${idPrefix}-month`;
  const categoryInputId = `${idPrefix}-category`;
  const amountInputId = `${idPrefix}-amount`;
  const suggestionsId = `${idPrefix}-suggestions`;
  const formErrorId = `${idPrefix}-form-error`;

  const day = useCalendarDay();
  const liveMonth = day.slice(0, 7);
  const [selectedMonth, setSelectedMonth] = useState(null);
  const [form, setForm] = useState(EMPTY_FORM);
  // Follow the current month until the user selects one.
  const draftMonth = form.category || form.amount ? form.month : null;
  const month = selectedMonth ?? draftMonth ?? liveMonth;
  const [editingId, setEditingId] = useState(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState(null);
  const [formError, setFormError] = useState(null);
  const [listError, setListError] = useState(null);
  const [notice, setNotice] = useState('');
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
  const [suggestionMenuPosition, setSuggestionMenuPosition] = useState(null);
  const categoryInputRef = useRef(null);
  const suggestionMenuRef = useRef(null);
  const amountInputRef = useRef(null);
  const [expandedId, setExpandedId] = useState(null);

  const displayedMonth = useRef(month);
  const query = useCategoryBudgetsQuery(month, day);
  const saveMutation = useSaveCategoryBudgetMutation();
  const deleteMutation = useDeleteCategoryBudgetMutation();

  const summary = query.data?.success ? query.data.data : null;
  const isError = query.isError || query.data?.success === false;
  const categories = summary?.categories ?? [];
  const unbudgeted = summary?.unbudgetedCategories ?? [];
  const totals = summary?.totals;
  const writable = summary?.writable === true && month >= liveMonth;

  // The open row can disappear during a refresh.
  const openRowId =
    expandedId !== null && categories.some((c) => c.id === expandedId) ? expandedId : null;

  const toggleRow = (id) => {
    setExpandedId(openRowId === id ? null : id);
  };

  const budgetListRef = useRef(null);
  const unbudgetedListRef = useRef(null);
  useVisibleRowCap(budgetListRef, [categories, openRowId], 'category-budget-row--expanded');
  useVisibleRowCap(unbudgetedListRef, [unbudgeted]);

  const seenSuggestions = new Set();
  const suggestions = [...unbudgeted, ...categories]
    .map((c) => c.category)
    .filter((name) => {
      const key = name?.trim().toLocaleLowerCase();
      if (!key || key === RESERVED_CATEGORY.toLocaleLowerCase() || seenSuggestions.has(key)) return false;
      seenSuggestions.add(key);
      return true;
    })
    .sort((a, b) => a.localeCompare(b));
  const filteredSuggestions = suggestions.filter((name) =>
    name.toLocaleLowerCase().includes(form.category.trim().toLocaleLowerCase())
  );

  useEffect(() => {
    if (!notice) return undefined;
    const timeout = window.setTimeout(() => setNotice(''), NOTICE_DURATION_MS);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  const positionSuggestionMenu = useCallback(() => {
    const rect = categoryInputRef.current?.getBoundingClientRect();
    if (!rect) return;
    setSuggestionMenuPosition({
      bottom: window.innerHeight - rect.top + 6,
      left: rect.left,
      width: rect.width,
      maxHeight: Math.min(174, Math.max(0, rect.top - 14)),
    });
  }, []);

  const closeSuggestions = useCallback(() => {
    setSuggestionsOpen(false);
    setActiveSuggestionIndex(-1);
  }, []);

  const openSuggestions = () => {
    if (editingId) return;
    positionSuggestionMenu();
    setSuggestionsOpen(true);
  };

  const selectSuggestion = (name) => {
    setForm((current) => ({ ...current, month, category: name }));
    categoryInputRef.current?.focus();
    closeSuggestions();
  };

  useEffect(() => {
    if (!suggestionsOpen) return undefined;
    const handleOutsidePointer = (event) => {
      if (!categoryInputRef.current?.contains(event.target) &&
          !suggestionMenuRef.current?.contains(event.target)) {
        closeSuggestions();
      }
    };
    document.addEventListener('pointerdown', handleOutsidePointer);
    window.addEventListener('resize', positionSuggestionMenu);
    window.addEventListener('scroll', positionSuggestionMenu, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointer);
      window.removeEventListener('resize', positionSuggestionMenu);
      window.removeEventListener('scroll', positionSuggestionMenu, true);
    };
  }, [suggestionsOpen, closeSuggestions, positionSuggestionMenu]);

  useEffect(() => {
    if (!suggestionsOpen || activeSuggestionIndex < 0) return;
    const activeOption = suggestionMenuRef.current?.querySelector('[aria-selected="true"]');
    activeOption?.scrollIntoView?.({ block: 'nearest' });
  }, [suggestionsOpen, activeSuggestionIndex]);

  const handleCategoryKeyDown = (event) => {
    if (editingId) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!suggestionsOpen) openSuggestions();
      if (filteredSuggestions.length > 0) {
        setActiveSuggestionIndex((current) => event.key === 'ArrowDown'
          ? (current + 1) % filteredSuggestions.length
          : (current < 0 ? filteredSuggestions.length - 1 : (current - 1 + filteredSuggestions.length) % filteredSuggestions.length));
      }
    } else if (event.key === 'Enter' && suggestionsOpen && activeSuggestionIndex >= 0) {
      event.preventDefault();
      selectSuggestion(filteredSuggestions[activeSuggestionIndex]);
    } else if (event.key === 'Escape' || event.key === 'Tab') {
      closeSuggestions();
    }
  };

  const resetForm = () => {
    setForm(EMPTY_FORM);
    setEditingId(null);
    setFormError(null);
    closeSuggestions();
  };

  useLayoutEffect(() => {
    if (displayedMonth.current === month) return;
    displayedMonth.current = month;
    setExpandedId(null);
    setConfirmingDeleteId(null);
    setListError(null);
    setFormError(null);
    setNotice('');
    closeSuggestions();
  }, [month, closeSuggestions]);

  const handleMonthChange = (e) => {
    const next = e.target.value;
    if (!MONTH_PATTERN.test(next)) return;
    setSelectedMonth(next);
    resetForm();
  };

  const monthInputRef = useRef(null);

  const openMonthPicker = () => {
    if (monthInputRef.current) {
      if (typeof monthInputRef.current.showPicker === 'function') {
        try {
          monthInputRef.current.showPicker();
          return;
        } catch (err) {
        }
      }
      monthInputRef.current.focus();
    }
  };

  const handleEdit = (row) => {
    closeSuggestions();
    setEditingId(row.id);
    setForm({ month, category: row.category, amount: minorToInputValue(row.amountMinor) });
    setFormError(null);
    setNotice('');
    requestAnimationFrame(() => {
      const input = amountInputRef.current;
      if (!input) return;
      input.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      const isMobileViewport = window.matchMedia?.('(max-width: 600px)').matches === true;
      if (!isMobileViewport) input.focus({ preventScroll: true });
    });
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    const category = form.category.trim();
    const amount = form.amount.trim();
    if (!writable || month < currentMonthKey() || !category || !amount || saveMutation.isPending) return;

    setFormError(null);
    setNotice('');
    saveMutation.mutate(
      { month, category, amount, day },
      {
        onSuccess: (data) => {
          if (displayedMonth.current !== month) return;
          if (!data?.success) {
            setFormError(describeError(data));
            return;
          }
          const saved = data.data?.budget?.category ?? category;
          if (data.data?.budget?.id) setExpandedId(data.data.budget.id);
          setNotice(`Saved the ${saved} budget.`);
          resetForm();
        },
        onError: (error) => {
          if (displayedMonth.current === month) setFormError(describeError(error));
        },
      }
    );
  };

  const handleConfirmDelete = (row) => {
    if (!writable || month < currentMonthKey()) return;
    setListError(null);
    setNotice('');
    deleteMutation.mutate(
      { id: row.id, month, day },
      {
        onSuccess: (data) => {
          if (displayedMonth.current !== month) return;
          setConfirmingDeleteId(null);
          if (!data?.success) {
            setListError(describeError(data));
            return;
          }
          if (editingId === row.id) resetForm();
          setNotice(`Deleted the ${row.category} budget.`);
        },
        onError: (error) => {
          if (displayedMonth.current !== month) return;
          setConfirmingDeleteId(null);
          setListError(describeError(error));
        },
      }
    );
  };

  const isFormIncomplete = !form.category.trim() || !form.amount.trim();

  const suggestionMenu = suggestionsOpen && !editingId && suggestionMenuPosition && createPortal(
    <ul
      id={suggestionsId}
      ref={suggestionMenuRef}
      className="category-budgets-suggestion-menu"
      role="listbox"
      aria-label="Category suggestions"
      style={suggestionMenuPosition}
    >
      {filteredSuggestions.length > 0 ? filteredSuggestions.map((name, index) => (
        <li
          id={`${suggestionsId}-option-${index}`}
          key={name}
          className="category-budgets-suggestion-option"
          role="option"
          aria-selected={index === activeSuggestionIndex}
          onMouseEnter={() => setActiveSuggestionIndex(index)}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => selectSuggestion(name)}
        >
          {name}
        </li>
      )) : (
        <li className="category-budgets-suggestion-empty" role="presentation">
          No matching suggestions — you can use your typed category.
        </li>
      )}
    </ul>,
    document.body
  );

  const renderTotals = () => (
    <div className="category-budgets-summary-section">
      <div className="category-budgets-summary-cards">
        {/* Total budget */}
        <div className="category-budgets-summary-card category-budgets-summary-card--total">
          <div className="category-budgets-stat-icon-wrap category-budgets-stat-icon-wrap--pink">
            <FaWallet aria-hidden="true" />
          </div>
          <div className="category-budgets-stat-info">
            <span className="category-budgets-stat-label">Total Budget</span>
            <strong className="category-budgets-stat-value">
              {totals.totalBudgetMinor === null ? 'Not set' : formatMinor(totals.totalBudgetMinor)}
            </strong>
          </div>
        </div>

        {/* Allocated */}
        <div className="category-budgets-summary-card category-budgets-summary-card--allocated">
          <div className="category-budgets-stat-icon-wrap category-budgets-stat-icon-wrap--purple">
            <FaCoins aria-hidden="true" />
          </div>
          <div className="category-budgets-stat-info">
            <span className="category-budgets-stat-label">Allocated</span>
            <strong className="category-budgets-stat-value">
              {formatMinor(totals.allocatedMinor)}
            </strong>
          </div>
        </div>

        {/* Unallocated */}
        <div className="category-budgets-summary-card category-budgets-summary-card--unallocated">
          <div className="category-budgets-stat-icon-wrap category-budgets-stat-icon-wrap--coral">
            <FaChartPie aria-hidden="true" />
          </div>
          <div className="category-budgets-stat-info">
            <span className="category-budgets-stat-label">Unallocated</span>
            <strong className="category-budgets-stat-value">
              {totals.totalBudgetMinor === null
                ? 'Set a total budget'
                : totals.overAllocated
                  ? 'Over-allocated'
                  : formatMinor(totals.unallocatedMinor)}
            </strong>
            {!totals.overAllocated && typeof totals.unallocatedMinor === 'number' && totals.unallocatedMinor > 0 && (
              <span className="sr-only"> ({formatMinor(totals.unallocatedMinor)} unallocated)</span>
            )}
          </div>
        </div>

        {/* Unbudgeted spending */}
        <div className="category-budgets-summary-card category-budgets-summary-card--unbudgeted">
          <div className="category-budgets-stat-icon-wrap category-budgets-stat-icon-wrap--pink">
            <FaChartLine aria-hidden="true" />
          </div>
          <div className="category-budgets-stat-info">
            <span className="category-budgets-stat-label">Unbudgeted Spending</span>
            <strong className="category-budgets-stat-value">
              {formatMinor(totals.unbudgetedSpentMinor)}
            </strong>
          </div>
        </div>
      </div>

      {totals.totalBudgetMinor === null && (
        <p className="category-budgets-note category-budgets-no-total-note">
          No monthly total budget is set for this month. Category budgets still work on their own.
        </p>
      )}

      {totals.overAllocated && (
        <p className="category-budgets-warning" role="alert">
          Warning: over-allocated by {formatMinor(totals.overAllocatedByMinor)}. Your category
          budgets add up to more than this month&apos;s total budget. Lower some category budgets
          or raise the total.
        </p>
      )}
    </div>
  );

  const renderForm = () => (
    <div className="category-budgets-form-card">
      <div className="category-budgets-form-header">
        <div className="category-budgets-form-badge" aria-hidden="true">
          <FaPlus />
        </div>
        <div className="category-budgets-form-header-text">
          <h3 className="category-budgets-form-title">
            {editingId ? 'Edit category budget' : 'Add a new category budget'}
          </h3>
          <p className="category-budgets-form-subtitle">
            Set a monthly limit for a category to track it separately from your overall budget.
          </p>
        </div>
      </div>

      <form
        className="category-budgets-form"
        onSubmit={handleSubmit}
        aria-label={editingId ? 'Edit category budget' : 'Add category budget'}
        noValidate
      >
        <div className="category-budgets-form-row">
          <div className="category-budgets-field category-budgets-field--category">
            <label htmlFor={categoryInputId}>Category</label>
            <div className="category-budgets-input-wrapper">
              <input
                id={categoryInputId}
                ref={categoryInputRef}
                type="text"
                role="combobox"
                aria-autocomplete="list"
                aria-haspopup="listbox"
                aria-expanded={suggestionsOpen && !editingId}
                aria-controls={suggestionsOpen && !editingId ? suggestionsId : undefined}
                aria-activedescendant={suggestionsOpen && activeSuggestionIndex >= 0 && filteredSuggestions[activeSuggestionIndex]
                  ? `${suggestionsId}-option-${activeSuggestionIndex}`
                  : undefined}
                value={form.category}
                placeholder="Select a category"
                maxLength={50}
                readOnly={Boolean(editingId)}
                onChange={(e) => {
                  setForm((f) => ({ ...f, month, category: e.target.value }));
                  setActiveSuggestionIndex(-1);
                  openSuggestions();
                }}
                onFocus={openSuggestions}
                onKeyDown={handleCategoryKeyDown}
                aria-invalid={formError?.field === 'category' ? true : undefined}
                aria-describedby={formError ? formErrorId : undefined}
                required
              />
              <FaChevronDown className="category-budgets-field-chevron" aria-hidden="true" />
            </div>
          </div>

          <div className="category-budgets-field category-budgets-field--amount">
            <label htmlFor={amountInputId}>Amount (₹)</label>
            <div className="category-budgets-input-wrapper category-budgets-input-wrapper--amount">
              <span className="category-budgets-currency-symbol" aria-hidden="true">₹</span>
              <input
                id={amountInputId}
                ref={amountInputRef}
                type="number"
                inputMode="decimal"
                min="0.01"
                step="0.01"
                placeholder="Enter amount"
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, month, amount: e.target.value }))}
                aria-invalid={formError?.field === 'amount' ? true : undefined}
                aria-describedby={formError ? formErrorId : undefined}
                required
              />
            </div>
          </div>

          <div className={`category-budgets-form-actions${editingId ? ' category-budgets-form-actions--editing' : ''}`}>
            <button
              type="submit"
              className="category-budget-button category-budget-button--submit"
              aria-label={editingId ? 'Update budget' : 'Add Budget'}
              disabled={saveMutation.isPending || isFormIncomplete}
            >
              <span className="category-budget-button-plus" aria-hidden="true">
                <FaPlus />
              </span>
              <span className="category-budget-button-label--desktop" aria-hidden="true">
                {saveMutation.isPending
                  ? 'Saving...'
                  : editingId
                    ? 'Update budget'
                    : 'Add Budget'}
              </span>
              {editingId && <span className="category-budget-button-label--mobile" aria-hidden="true">Update</span>}
            </button>
            {editingId && (
              <button
                type="button"
                className="category-budget-button category-budget-button--cancel"
                onClick={resetForm}
                disabled={saveMutation.isPending}
                aria-label="Cancel edit"
              >
                <span className="category-budget-button-label--desktop" aria-hidden="true">Cancel edit</span>
                <span className="category-budget-button-label--mobile" aria-hidden="true">Cancel</span>
              </button>
            )}
          </div>
        </div>

        {formError && (
          <p id={formErrorId} className="category-budgets-error" role="alert">
            {formError.message}
          </p>
        )}
      </form>
      {suggestionMenu}
    </div>
  );

  return (
    <section className="category-budgets" aria-labelledby={`${idPrefix}-heading`}>
      <div className="category-budgets-header">
        <div className="category-budgets-heading-group">
          <div className="category-budgets-title-wrapper">
            <span className="category-budgets-title-bar" aria-hidden="true" />
            <h2 id={`${idPrefix}-heading`}>Category Budgets</h2>
          </div>
          {summary?.rolloverPolicy === 'none' && (
            <p className="category-budgets-rollover-subtitle">
              Unspent amounts don&apos;t carry over to next month.
            </p>
          )}
        </div>

        <div className="category-budgets-month">
          <label htmlFor={monthInputId}>Month</label>
          <div
            className="category-budgets-month-control"
            onClick={openMonthPicker}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                openMonthPicker();
              }
            }}
            aria-label={`Select month, currently ${monthHeaderDisplay(month)}`}
          >
            <FaCalendarAlt className="category-budgets-month-icon" aria-hidden="true" />
            <span className="category-budgets-month-display">
              {monthHeaderDisplay(month)}
            </span>
            <FaChevronDown className="category-budgets-month-chevron" aria-hidden="true" />
            <input
              ref={monthInputRef}
              id={monthInputId}
              type="month"
              value={month}
              onChange={handleMonthChange}
              onClick={(e) => {
                if (typeof e.target.showPicker === 'function') {
                  try {
                    e.target.showPicker();
                  } catch (err) {}
                }
              }}
              className="category-budgets-month-native-input"
              aria-label="Month"
            />
          </div>
        </div>
      </div>

      <QueryState
        isLoading={query.isLoading}
        isError={isError}
        onRetry={() => query.refetch()}
        loadingLabel="Loading category budgets..."
        errorLabel="Couldn't load category budgets."
      >
        {summary && totals && (
          <>
            {!writable && (
              <p className="category-budgets-note category-budgets-readonly">
                {monthLabel(summary.month ?? month)} is read-only. Category budgets can only be changed
                for the current month and upcoming months.
              </p>
            )}

            {!writable && draftMonth === month && (
              <p className="category-budgets-note" role="status">
                Unsaved {monthLabel(month)} draft — {form.category || 'No category'}
                {form.amount && ` · ₹${form.amount}`}. Copy these details before switching months.
              </p>
            )}

            {renderTotals()}

            {notice && (
              <p className="category-budgets-notice" role="status">
                {notice}
              </p>
            )}

            {listError && (
              <p className="category-budgets-error" role="alert">
                {listError.message}
              </p>
            )}

            <div className={`category-budgets-panels${categories.length > 0 ? ' category-budgets-panels--list' : ''}`}>
              {/* Category budgets */}
              <div className={`category-budgets-panel category-budgets-panel--left${categories.length === 0 ? ' category-budgets-panel--empty' : ' category-budgets-panel--list'}`}>
                {categories.length === 0 ? (
                  <div className="category-budgets-empty">
                    <EmptyCategoryBudgetsArt />
                    <h3 className="category-budgets-empty-title">
                      No category budgets set.
                    </h3>
                    {writable && (
                      <p className="category-budgets-empty-subtitle">
                        Give a category like Food or Travel its own limit to track it separately from
                        your overall budget.
                      </p>
                    )}
                  </div>
                ) : (
                  <>
                    <CardCornerWave />
                    <div className="category-budgets-list-header">
                      <div className="category-budgets-list-icon" aria-hidden="true">
                        <FaChartBar />
                      </div>
                      <div className="category-budgets-list-header-text">
                        <h3 className="category-budgets-list-title">Category Budgets</h3>
                        <p className="category-budgets-list-subtitle">
                          {writable
                            ? 'Tap a category to view details and actions.'
                            : 'Tap a category to view details.'}
                        </p>
                      </div>
                    </div>
                  <ul ref={budgetListRef} className="category-budgets-list" aria-label="Category budgets">
                    {categories.map((row) => (
                      <CategoryBudgetRow
                        key={row.id}
                        row={row}
                        writable={writable}
                        isExpanded={openRowId === row.id}
                        detailId={`${idPrefix}-budget-${row.id}`}
                        onToggle={toggleRow}
                        isConfirmingDelete={confirmingDeleteId === row.id}
                        isDeleting={deleteMutation.isPending}
                        onEdit={handleEdit}
                        onRequestDelete={setConfirmingDeleteId}
                        onCancelDelete={() => setConfirmingDeleteId(null)}
                        onConfirmDelete={handleConfirmDelete}
                      />
                    ))}
                  </ul>
                  </>
                )}
              </div>

              {/* Unbudgeted categories */}
              <div className="category-budgets-panel category-budgets-panel--right">

                <div className="category-budgets-panel-header">
                  <div className="category-budgets-panel-icon-wrap" aria-hidden="true">
                    <FaChartBar />
                  </div>
                  <div className="category-budgets-panel-header-text">
                    <h3
                      className="category-budgets-panel-title"
                      aria-label={`Unbudgeted categories. Unbudgeted spending: ${formatMinor(totals.unbudgetedSpentMinor)}`}
                    >
                      Unbudgeted categories
                    </h3>
                    <p className="category-budgets-panel-subtitle">
                      These are part of your unbudgeted spending ({formatMinor(totals.unbudgetedSpentMinor)}).
                    </p>
                  </div>
                </div>

                {unbudgeted.length > 0 ? (
                  <ul
                    ref={unbudgetedListRef}
                    className="category-budgets-unbudgeted-list"
                    aria-label="Unbudgeted spending by category"
                  >
                    {unbudgeted.map((c) => {
                      const [Icon, tone] = categoryVisual(c.category);
                      return (
                        <li key={c.category} className="category-budgets-unbudgeted-item">
                          <span className={`category-budget-icon category-budget-icon--${tone}`}>
                            <Icon aria-hidden="true" />
                          </span>
                          <span className="category-budgets-unbudgeted-name">{c.category}</span>
                          <strong className="category-budgets-unbudgeted-amount">{formatMinor(c.spentMinor)}</strong>
                          <span className="sr-only">{c.category}: {formatMinor(c.spentMinor)}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <div className="category-budgets-unbudgeted-empty">
                    <p className="category-budgets-note">No unbudgeted spending for this month.</p>
                  </div>
                )}
              </div>
            </div>

            {writable && renderForm()}
          </>
        )}
      </QueryState>
    </section>
  );
};

export default CategoryBudgets;
