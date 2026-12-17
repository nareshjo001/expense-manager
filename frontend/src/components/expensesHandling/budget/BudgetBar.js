import React, { useEffect, useState } from 'react';
// DAT-001-T06 -- all money renders through the shared formatter.
import { formatMoney, rupeesToMinor } from "../../../utils/money";
import { format } from 'date-fns';
import './BudgetBar.css';
import icons from '../../imports/iconsImport';
import { FetchingLoader } from '../../alertsEffects/FetchingLoader';

// Progress bar showing the current month's budget usage, with an animated fill and over-budget alert state.
const BudgetBar = ({ monthlyBudgets, isStale = false }) => {
  const currentMonth = format(new Date(), 'MMM yyyy');

  const budget = monthlyBudgets.find(b => b.month === currentMonth);

  const budgetMinor = budget?.budget == null ? (budget?.budgetMinor ?? 0) : rupeesToMinor(Number(budget.budget));
  const spentMinor = budget?.spent == null ? (budget?.spentMinor ?? 0) : rupeesToMinor(Number(budget.spent));

  const percentage = budgetMinor
    ? Math.round((spentMinor / budgetMinor) * 100)
    : 0;

  const [fill, setFill] = useState(0);

  // Delays the fill update so the width change animates via CSS transition instead of jumping instantly.
  useEffect(() => {
    const timeout = setTimeout(() => setFill(percentage), 100);
    return () => clearTimeout(timeout);
  }, [percentage]);

  return (
    <div className="budget-bar-wrapper">
      <div className="budget-label">Budget - {format(currentMonth, 'MMM')}</div>

      <div className="progress-hover-zone">
        <div className="tooltip-text">
          { percentage <=100 ? (
            <div>
            <div><strong>Budget Set:</strong> {formatMoney(null, budgetMinor)}</div>
            <div><strong>Spent:</strong> {formatMoney(null, spentMinor)}</div>
            <div>{percentage}% of budget used</div>
            </div> ) : (
          'Uh-oh! Budget busted. Time to slow down!'
          )}
        </div>

        <div className="progress-container">
          <div
            className="progress-bar"
            style={{ width: `${fill}%` }}
          ></div>

          <div className="bar-circle">
            {percentage <= 100 ?
              `${percentage}%` :
              <img src={icons.alertIcon} className="alert-icon" alt="alert-icon"/>
            }
          </div>
        </div>
      </div>

      {isStale && (
        <div className="budget-refreshing-note" role="status">
          <FetchingLoader />
          <span>Budget is refreshing</span>
        </div>
      )}
    </div>
  );
};

export default BudgetBar;