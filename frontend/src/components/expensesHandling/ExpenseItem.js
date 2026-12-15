import React, { useState, useEffect } from "react";
// DAT-001-T06 -- all money renders through the shared formatter.
import { formatMoney } from "../../utils/money";
import { differenceInCalendarDays } from "date-fns";
import "./ExpenseItem.css";
import { useNavigate } from "react-router-dom";
import { useIsMobile } from "../hooks/useIsMobile";

import { signUpSuccessToast, signUpErrorToast } from "../alertsEffects/toastMessages";
import { useUpdateRecurringMutation } from "../../hooks/mutations/useUpdateRecurringMutation";

// Single expense card with edit, delete, and recurring-toggle actions.
const ExpenseItem = ({
  expense,
  today = new Date(),
  onDelete,
  setIsEdit,
  isMobileMenuOpen,
  onToggleMobileMenu,
  onCloseMobileMenu,
}) => {
  const navigate = useNavigate();
  const isMobile = useIsMobile();

  const [showMenu, setShowMenu] = useState(false);
  const isMenuControlled = typeof isMobileMenuOpen === "boolean" && typeof onToggleMobileMenu === "function";
  const menuOpen = isMenuControlled ? isMobileMenuOpen : showMenu;

  const updateRecurringMutation = useUpdateRecurringMutation();
  const isRecurring = expense.isRecurring;
  const isOccurrence = expense.isRecurringOccurrence === true;

  // Preserves the standalone card behavior when a parent is not coordinating mobile menus.
  useEffect(() => {
    if (!isMenuControlled && !isMobile && showMenu) {
      setShowMenu(false);
    }
  }, [isMobile, isMenuControlled, showMenu]);

  const closeMobileMenu = () => {
    if (isMenuControlled) {
      onCloseMobileMenu?.();
      return;
    }

    setShowMenu(false);
  };

  const toggleMobileMenu = () => {
    if (isMenuControlled) {
      onToggleMobileMenu();
      return;
    }

    setShowMenu((prev) => !prev);
  };

  const handleEdit = () => {
    closeMobileMenu();
    setIsEdit({ enableEdit: true, expense_id: expense._id });
    navigate("/add");
  };

  const handleRecurring = () => {
    closeMobileMenu();
    const newRecurringState = !isRecurring;

    updateRecurringMutation.mutate(
      { expenseId: expense._id, isRecurring: newRecurringState },
      {
        onSuccess: (data) => signUpSuccessToast(data),
        onError: (err) => {
          // 401/429/409 are already surfaced by the shared axios interceptor — avoid toasting a second time.
          const status = err.response?.status;
          if (status === 401 || status === 429 || status === 409) {
            return;
          }

          if (err.response?.data) {
            signUpErrorToast(err.response.data);
          } else {
            console.log("Error Make recurring: ", err);
          }
        },
      }
    );
  };

  // Formats date as: "Today / X days ago • DD Mon YYYY"
  const formatDate = (isoString) => {
    const date = new Date(isoString);
    const diffDays = Math.max(0, differenceInCalendarDays(today, date));

    let relative;
    if (diffDays === 0) {
      relative = "Today";
    } else if (diffDays === 1) {
      relative = "1 day ago";
    } else {
      relative = `${diffDays} days ago`;
    }

    const absolute = date.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });

    return `${relative} • ${absolute}`;
  };

  return (
    <div className={`expense-card ${menuOpen ? "menu-open" : ""}`}>
      <div className="expense-header">
        <span className="expense-title">{expense.expenseName}</span>

        <div className="expense-actions">
          <span className="expense-amount">
            {isMobile ? (
                <span>{formatMoney(expense.expenseAmount, expense.expenseAmountMinor)}</span>
              ) : (
                <span>Amount: {formatMoney(expense.expenseAmount, expense.expenseAmountMinor)}</span>
              )}
          </span>

          <div className="desktop-actions">
            
            <button className="icon-btn edit" onClick={handleEdit} title="Edit" aria-label="Edit expense">
              <svg viewBox="0 0 24 24" className="icon">
                <path d="M12 20h9"></path>
                <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path>
              </svg>
            </button>

            {!isOccurrence && (
              <button className="icon-btn recurring" onClick={handleRecurring} title={isRecurring ? "Unmark recurring" : "Mark recurring"} aria-label={isRecurring ? "Unmark as recurring" : "Mark as recurring"} aria-pressed={isRecurring}>
                {!isRecurring ?
                    <svg viewBox="0 0 24 24" className="icon">
                      <path d="M17 1l4 4-4 4"></path>
                      <path d="M3 11V9a4 4 0 0 1 4-4h14"></path>
                      <path d="M7 23l-4-4 4-4"></path>
                      <path d="M21 13v2a4 4 0 0 1-4 4H3"></path>
                    </svg>
                  :
                    <svg viewBox="0 0 24 24" className="icon">
                      <circle cx="12" cy="12" r="9" />
                      <line x1="8" y1="8" x2="16" y2="16" />
                      <line x1="16" y1="8" x2="8" y2="16" />
                    </svg>
                }
              </button>
            )}
            
            <button className="icon-btn delete" onClick={() => onDelete(expense._id)} title="Delete" aria-label="Delete expense">
              <svg viewBox="0 0 24 24" className="icon">
                <polyline points="3 6 5 6 21 6"></polyline>

                <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path>

                <path d="M10 11v6"></path>
                <path d="M14 11v6"></path>

                <path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path>
              </svg>
            
            </button>
          </div>

          <button
            className="mobile-menu-btn"
            type="button"
            aria-label="Expense actions"
            aria-expanded={menuOpen}
            onClick={toggleMobileMenu}
          >
            <svg viewBox="0 0 24 24" className="icon">
              <circle cx="12" cy="5" r="1.5"></circle>
              <circle cx="12" cy="12" r="1.5"></circle>
              <circle cx="12" cy="19" r="1.5"></circle>
            </svg>
          </button>
        </div>
      </div>

      <div className="expense-details">
        {isOccurrence && <span className="expense-description">Recurring payment</span>}
        {(!isOccurrence || expense.expenseDescription !== "Auto logged recurring expense") && (
          <span className="expense-description">{expense.expenseDescription}</span>
        )}

        <span className="expense-date">
          <span className="date-text">
            {formatDate(expense.expenseDate)}
          </span>
        </span>
      </div>

      {menuOpen && (
        <div className="mobile-menu">
          <button onClick={handleEdit}>Edit</button>

          <button onClick={() => {
            closeMobileMenu();
            onDelete(expense._id);
          }}>Delete</button>

          {!isOccurrence && (
            <button onClick={handleRecurring}>
              {isRecurring ? 'Unmark recurring' : 'Mark Recurring'}
            </button>
          )}
        </div>
      )}
    </div>
  );
};

export default ExpenseItem;
