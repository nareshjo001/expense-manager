import React, { useState } from 'react';
import { format } from 'date-fns';
import { formatMoney } from '../../../utils/money';
import './SetBudget.css';
import '../../common/QueryState.css';
import { expenseAddSuccessToast, expenseAddErrorToast } from '../../alertsEffects/toastMessages';
import BudgetBar from './BudgetBar';
import { useBudgetSummary } from '../../../hooks/queries/useBudgetSummary';
import { FetchingLoader } from '../../alertsEffects/FetchingLoader';
import { useCreateBudgetMutation } from '../../../hooks/mutations/useCreateBudgetMutation';

// Sets or displays the current month's budget, reading from the shared budgets query.
const SetBudget = () => {
  const { monthlyBudgets, budgetStatus, isCurrentMonthStale, refetchBudgets } = useBudgetSummary();
  const createBudgetMutation = useCreateBudgetMutation();

  const [draft, setDraft] = useState(null);
  const currentMonth = format(new Date(), 'MMM yyyy');
  const alreadySet = monthlyBudgets.some(b => b.month === currentMonth);
  const currentDraft = draft?.month === currentMonth;

  const handleBudgetSubmit = () => {
    // A suspended tab can receive a click before its calendar timer runs.
    const now = new Date();
    if (!currentDraft || alreadySet || createBudgetMutation.isPending) return;
    if (draft.month !== format(now, 'MMM yyyy')) {
      setDraft({ ...draft });
      return;
    }

    createBudgetMutation.mutate({
      budget: Number(draft.amount),
      budgetMonth: draft.month,
      utcOffsetMinutes: -now.getTimezoneOffset(),
    }, {
      onSuccess: (data) => {
        if (!data.success) {
          expenseAddErrorToast(data);
          console.error("Error setting budget:", data.message);
          return;
        }

        expenseAddSuccessToast(data);

        // Reset UI state only after a verified successful save
        setDraft(current => current === draft ? null : current);
      },
      onError: (error) => {
        // 401/429/409 are already surfaced by the shared axios interceptor — avoid toasting a second time.
        const status = error.response?.status;
        if (status === 401 || status === 429 || status === 409) return;
        expenseAddErrorToast(error.response?.data || { message: "Failed to set budget." });
      },
    });
  };

  // Previously plain text with no ARIA role and no way to recover from a failed fetch short of reloading the page.
  if (budgetStatus === "loading") {
    return (
      <div className="set-budget">
        <h1>Monthly Budget</h1>
        <span className="query-state-spinner" aria-hidden="true" />
        <p role="status" aria-live="polite">Fetching budget...</p>
      </div>
    );
  }

  if (budgetStatus === "error") {
    return (
      <div className="set-budget">
        <h1>Monthly Budget</h1>
        <p role="alert" aria-live="assertive">Network Error</p>
        <button
          type="button"
          className="query-state-retry"
          onClick={() => refetchBudgets?.()}
        >
          Retry
        </button>
      </div>
    );
  }

  return (
    <div>
      {draft?.amount && !currentDraft && (
        <p role="status">
          Your {draft.month} draft of {formatMoney(Number(draft.amount))} was not applied to {currentMonth}.
        </p>
      )}
      {!currentDraft && !alreadySet && (
        <div className="set-budget">
          <h1>Set Your Monthly Budget!</h1>
          <button 
            className="setbudget-button" 
            onClick={() => setDraft({ month: currentMonth, amount: "" })}
          >
            Set
          </button>
        </div>
      )}

      {currentDraft && !alreadySet && (
        <div className="set-budget">
          <input
            type="number"
            aria-label={`Budget for ${draft.month}`}
            value={draft.amount}
            disabled={createBudgetMutation.isPending}
            placeholder="Enter Your Budget"
            onChange={e => setDraft({ ...draft, amount: e.target.value })}
            min={0}
            step="any"
            required
          />
          <button
            className="confirm"
            onClick={handleBudgetSubmit}
            disabled={createBudgetMutation.isPending || !(Number(draft.amount) > 0)}
          >
            {createBudgetMutation.isPending ? <FetchingLoader /> :  "Confirm"}
          </button>
        </div>
      )}

      {alreadySet && (
        <div className="budget-notify set-budget">
          <BudgetBar monthlyBudgets={monthlyBudgets} isStale={isCurrentMonthStale} />
        </div>
      )}
    </div>
  );
};

export default SetBudget;