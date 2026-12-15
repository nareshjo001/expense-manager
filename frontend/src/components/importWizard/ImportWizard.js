import React, { useRef, useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { FaFileAlt, FaChevronDown } from "react-icons/fa";
import "./ImportWizard.css";

import QueryState from "../common/QueryState";
import { useImportHeadersMutation } from "../../hooks/mutations/useImportHeadersMutation";
import { useCreateImportSessionMutation } from "../../hooks/mutations/useCreateImportSessionMutation";
import { useImportSessionQuery } from "../../hooks/queries/useImportSessionQuery";
import { useDecideImportRowMutation } from "../../hooks/mutations/useDecideImportRowMutation";
import { useCommitImportSessionMutation } from "../../hooks/mutations/useCommitImportSessionMutation";
import { formatMoney } from "../../utils/money";
import {
  importSessionCreatedToast,
  importSessionCreateErrorToast,
  importCommitSuccessToast,
  importCommitErrorToast,
} from "../alertsEffects/toastMessages";

const IMPORT_FILE_ERROR_MESSAGES = {
  IMPORT_EMPTY_FILE: "That file is empty.",
  IMPORT_TOO_MANY_ROWS: "This file has too many rows -- the limit is 5,000.",
  IMPORT_MALFORMED_ROW: "This file has a row that couldn't be read. Please check its formatting.",
  FILE_TOO_LARGE: "This file is too large to upload.",
};

const ROW_ERROR_MESSAGES = {
  MISSING_DATE: "Missing date",
  INVALID_DATE: "Invalid date",
  MISSING_AMOUNT: "Missing amount",
  INVALID_AMOUNT: "Invalid amount",
  MISSING_MERCHANT: "Missing merchant name",
  MISSING_CATEGORY: "Enter a category before accepting this row.",
};

const MAPPING_FIELDS = [
  { key: "date", label: "Date", required: true },
  { key: "amount", label: "Amount", required: true },
  { key: "merchant", label: "Merchant", required: true },
  { key: "category", label: "Category", required: false },
];

const EMPTY_MAPPING = { date: "", amount: "", merchant: "", category: "" };

const ROW_DECISION_ERROR_FALLBACK = "Couldn't save this row's decision. Please try again.";

function savedCategory(row) {
  return row.resolvedCategory ?? (row.mapped?.expenseCategory?.trim() || row.suggestedCategory?.trim() || "");
}

function skipReason(row) {
  if (row.decision === "skip") return "Skipped during review";
  if (row.validationErrors?.length) {
    return row.validationErrors.map((code) => code === "MISSING_CATEGORY"
      ? "Missing category" : ROW_ERROR_MESSAGES[code] || code).join(", ");
  }
  return "Not accepted during review";
}

const ImportWizard = () => {
  const [step, setStep] = useState("upload");
  const [selectedFile, setSelectedFile] = useState(null);
  const [headerRow, setHeaderRow] = useState([]);
  const [mapping, setMapping] = useState(EMPTY_MAPPING);
  const [uploadError, setUploadError] = useState(null);
  const [sessionId, setSessionId] = useState(null);
  const [rowActionError, setRowActionError] = useState(null);
  const [categoryEdits, setCategoryEdits] = useState({});
  const [committedSession, setCommittedSession] = useState(null);

  const fileInputRef = useRef(null);
  const stepsContainerRef = useRef(null);

  useEffect(() => {
    const container = stepsContainerRef.current;
    if (!container) return;

    const frameId = requestAnimationFrame(() => {
      const activeItem = container.querySelector("li.active");
      if (!activeItem) return;

      const containerRect = container.getBoundingClientRect();
      const itemRect = activeItem.getBoundingClientRect();
      const currentScrollLeft = container.scrollLeft;
      const offsetWithinContainer = itemRect.left - containerRect.left + currentScrollLeft;
      const targetScrollLeft = offsetWithinContainer - (container.clientWidth / 2) + (itemRect.width / 2);

      if (typeof container.scrollTo === "function") {
        container.scrollTo({
          left: Math.max(0, targetScrollLeft),
          behavior: "smooth",
        });
      } else {
        container.scrollLeft = Math.max(0, targetScrollLeft);
      }
    });

    return () => cancelAnimationFrame(frameId);
  }, [step]);

  const headersMutation = useImportHeadersMutation();
  const createSessionMutation = useCreateImportSessionMutation();
  const sessionQuery = useImportSessionQuery(sessionId);
  const decideRowMutation = useDecideImportRowMutation();
  const commitMutation = useCommitImportSessionMutation();

  const session = sessionQuery.data?.success ? sessionQuery.data.data : null;
  const rows = session?.rows || [];

  const resetWizard = () => {
    setStep("upload");
    setSelectedFile(null);
    setHeaderRow([]);
    setMapping(EMPTY_MAPPING);
    setUploadError(null);
    setSessionId(null);
    setRowActionError(null);
    setCategoryEdits({});
    setCommittedSession(null);
  };

  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (!file) return;

    setUploadError(null);
    setSelectedFile(file);

    headersMutation.mutate(
      { file },
      {
        onSuccess: (result) => {
          if (!result?.success) {
            setUploadError(result?.message || "Couldn't read this file. Please try again.");
            return;
          }

          const suggested = result.suggestedMapping || {};
          setHeaderRow(result.headerRow || []);
          setMapping({
            date: suggested.date || "",
            amount: suggested.amount || "",
            merchant: suggested.merchant || "",
            category: suggested.category || "",
          });
          setStep("mapping");
        },
        onError: (error) => {
          const data = error.response?.data || {};
          setUploadError(
            IMPORT_FILE_ERROR_MESSAGES[data.errorCode] || data.message || "Couldn't read this file. Please try again."
          );
        },
      }
    );
  };

  const handleMappingChange = (key, value) => {
    setMapping((prev) => ({ ...prev, [key]: value }));
  };

  const isMappingComplete = Boolean(mapping.date && mapping.amount && mapping.merchant);

  // Reuse the original file when applying the mapping.
  const handlePreview = () => {
    if (!selectedFile || !isMappingComplete) return;

    createSessionMutation.mutate(
      {
        file: selectedFile,
        columnMapping: {
          date: mapping.date,
          amount: mapping.amount,
          merchant: mapping.merchant,
          category: mapping.category || null,
        },
      },
      {
        onSuccess: (result) => {
          if (!result?.success) return;
          setSessionId(result.data.id);
          importSessionCreatedToast(result.data.rows.length);
          setStep("preview");
        },
        onError: (error) => importSessionCreateErrorToast(error.response?.data),
      }
    );
  };

  const busy = decideRowMutation.isPending || commitMutation.isPending;
  const handleRowDecision = (rowIndex, decision) => {
    if (!sessionId || busy) return;

    setRowActionError(null);
    const category = decision === "accept" ? categoryEdits[rowIndex]?.trim() : undefined;
    decideRowMutation.mutate(
      { id: sessionId, rowIndex, decision, category },
      {
        onSuccess: () => setCategoryEdits((prev) => {
          const next = { ...prev };
          delete next[rowIndex];
          return next;
        }),
        onError: (error) => {
          const data = error.response?.data;
          const reason = data?.validationErrors?.map((code) => ROW_ERROR_MESSAGES[code] || code).join(", ");
          setRowActionError(`Row ${rowIndex + 1} · ${reason || data?.message || ROW_DECISION_ERROR_FALLBACK}`);
        },
      }
    );
  };

  const previewRows = rows.map((row) => {
    const saved = savedCategory(row);
    const category = categoryEdits[row.rowIndex] ?? saved;
    const errors = (row.validationErrors || []).filter((code) => code !== "MISSING_CATEGORY");
    if (!category.trim()) errors.push("MISSING_CATEGORY");
    return { row, category, errors, edited: category !== saved };
  });
  const acceptedRows = previewRows.filter(({ row }) => row.decision === "accept");
  const skippedRows = rows.filter((row) => row.decision === "skip");
  const pendingRows = rows.filter((row) => row.decision === "pending");
  const errorRows = previewRows.filter(({ errors }) => errors.length);
  const commitCount = acceptedRows.filter(({ errors, edited }) => !errors.length && !edited).length;
  const needsReview = acceptedRows.length !== commitCount;
  const canCommit = commitCount > 0 && !busy && !needsReview;

  const handleCommit = () => {
    if (!sessionId || !canCommit) return;

    commitMutation.mutate(sessionId, {
      onSuccess: (result) => {
        if (!result?.success) return;
        setCommittedSession(result.data);
        importCommitSuccessToast(result.data.committedCount);
        setStep("done");
      },
      onError: (error) => importCommitErrorToast(error.response?.data),
    });
  };

  return (
    <div className="import-wizard import-wizard-page">
      <div className="import-wizard-card">
        <div className="import-wizard-header">
          <div className="import-wizard-title-wrapper">
            <span className="import-wizard-accent-bar" aria-hidden="true" />
            <h2 className="import-wizard-heading">Import Expenses from CSV</h2>
          </div>

          <ol ref={stepsContainerRef} className="import-wizard-steps" aria-label="Import steps">
            <li className={step === "upload" ? "active" : ""}>
              <span className="import-step-pill">1. Upload</span>
            </li>
            <li className={step === "mapping" ? "active" : ""}>
              <span className="import-step-pill">2. Map columns</span>
            </li>
            <li className={step === "preview" ? "active" : ""}>
              <span className="import-step-pill">3. Preview</span>
            </li>
            <li className={step === "done" ? "active" : ""}>
              <span className="import-step-pill">4. Done</span>
            </li>
          </ol>
        </div>

        {step === "upload" && (
          <div className="import-wizard-upload">
            <div className="import-field">
              <label htmlFor="import-file-input" className="import-section-label">
                Select a CSV file
              </label>

              <div
                className="import-upload-surface"
                onClick={() => fileInputRef.current?.click()}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    fileInputRef.current?.click();
                  }
                }}
              >
                <div className="import-upload-left">
                  <div className="import-upload-icon-badge" aria-hidden="true">
                    <FaFileAlt className="import-upload-icon" />
                  </div>
                  <div className="import-upload-text">
                    <span className="import-upload-title">Choose a CSV file to upload</span>
                    <span className="import-upload-status">
                      {selectedFile ? selectedFile.name : "No file chosen"}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  className="import-choose-file-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    fileInputRef.current?.click();
                  }}
                >
                  Choose File
                </button>

                <input
                  id="import-file-input"
                  ref={fileInputRef}
                  type="file"
                  accept=".csv"
                  onChange={handleFileChange}
                  className="import-file-input-hidden"
                  aria-describedby={uploadError ? "import-file-error" : undefined}
                />
              </div>
            </div>

            {headersMutation.isPending && (
              <p className="import-wizard-hint" role="status">Reading this file…</p>
            )}

            {uploadError && (
              <p id="import-file-error" className="import-wizard-error" role="alert">
                {uploadError}
              </p>
            )}
          </div>
        )}

        {step === "mapping" && (
          <div className="import-wizard-mapping">
            <p className="import-wizard-hint">
              Match each column in your file to an expense field. We've pre-filled our best guess below.
              If your file has no category column, review suggestions or enter categories in the next step.
            </p>

            <div className="import-mapping-grid">
              {MAPPING_FIELDS.map(({ key, label, required }) => (
                <div className="import-field" key={key}>
                  <label htmlFor={`import-map-${key}`}>
                    {label}
                    {required ? "" : " (optional)"}
                  </label>
                  <div className="import-select-wrapper">
                    <select
                      id={`import-map-${key}`}
                      value={mapping[key]}
                      onChange={(e) => handleMappingChange(key, e.target.value)}
                    >
                      <option value="">{required ? "Choose a column" : "None"}</option>
                      {headerRow.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                    <span className="import-select-arrow" aria-hidden="true">
                      <FaChevronDown />
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="import-wizard-actions">
              <button type="button" className="import-wizard-secondary-btn" onClick={resetWizard}>
                Start over
              </button>
              <button
                type="button"
                className="import-wizard-primary-btn"
                onClick={handlePreview}
                disabled={!isMappingComplete || createSessionMutation.isPending}
              >
                {createSessionMutation.isPending ? "Loading preview…" : "Preview"}
              </button>
            </div>
          </div>
        )}

        {step === "preview" && (
          <div className="import-wizard-preview">
            <QueryState
              isLoading={sessionQuery.isLoading}
              isError={sessionQuery.isError}
              isEmpty={!sessionQuery.isLoading && !sessionQuery.isError && !session}
              onRetry={sessionQuery.refetch}
              loadingLabel="Loading your preview…"
              errorLabel="We couldn't load this import's preview. Please try again."
              emptyLabel="This import session isn't available."
            >
              {session && (
                <>
                  <div className="import-wizard-totals">
                    <span className="import-wizard-total import-wizard-total--accepted">
                      {commitCount} accepted
                    </span>
                    <span className="import-wizard-total import-wizard-total--skipped">
                      {skippedRows.length} skipped
                    </span>
                    <span className="import-wizard-total import-wizard-total--pending">
                      {pendingRows.length} pending
                    </span>
                    <span className="import-wizard-total import-wizard-total--errors">
                      {errorRows.length} with errors
                    </span>
                  </div>

                  {rowActionError && (
                    <p className="import-wizard-error" role="alert">{rowActionError}</p>
                  )}

                  <ul className="import-row-list">
                    {previewRows.map(({ row, category, errors, edited }) => {
                      const rowHasErrors = errors.length > 0;
                      const mapped = row.mapped || {};
                      const locked = busy || Boolean(row.committedExpenseId);
                      const accepted = row.decision === "accept";

                      return (
                        <li key={row.rowIndex} className={`import-row-item import-row-item--${row.decision}`}>
                          <div className="import-row-main">
                            <span className="import-row-name">{mapped.expenseName || "—"}</span>
                            <span className="import-row-meta">
                              {formatMoney(mapped.expenseAmount)}
                              {mapped.expenseDate ? ` · ${mapped.expenseDate}` : ""}
                            </span>
                            <span className="import-row-raw">Raw: {(row.raw || []).join(" | ")}</span>
                            <label className="import-row-category">
                              Category
                              <input
                                aria-label={`Category for row ${row.rowIndex + 1}`}
                                value={category}
                                disabled={locked}
                                placeholder="Enter category"
                                onChange={(event) => {
                                  const value = event.target.value;
                                  setCategoryEdits((prev) => ({ ...prev, [row.rowIndex]: value }));
                                }}
                              />
                            </label>
                          </div>

                          <div className="import-row-flags">
                            {row.duplicateCandidateExpenseId && (
                              <span className="import-row-badge import-row-badge--duplicate">
                                Possible duplicate of an existing expense
                              </span>
                            )}
                            {row.suggestedCategory && (
                              <span className="import-row-badge import-row-badge--suggestion">
                                Suggested: {row.suggestedCategory}
                              </span>
                            )}
                            {rowHasErrors && (
                              <ul className="import-row-errors">
                                {errors.map((code) => (
                                  <li key={code}>{ROW_ERROR_MESSAGES[code] || code}</li>
                                ))}
                              </ul>
                            )}
                          </div>

                          <div className="import-row-actions">
                            <button
                              type="button"
                              className="import-row-accept-btn"
                              onClick={() => handleRowDecision(row.rowIndex, "accept")}
                              disabled={rowHasErrors || locked || (accepted && !edited)}
                              title={rowHasErrors ? "Fix this row's errors before accepting it" : undefined}
                            >
                              {accepted && edited ? "Save category" : "Accept"}
                            </button>
                            <button
                              type="button"
                              className="import-row-skip-btn"
                              onClick={() => handleRowDecision(row.rowIndex, "skip")}
                              disabled={locked || row.decision === "skip"}
                            >
                              Skip
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>

                  {needsReview && (
                    <p role="status" className="import-wizard-hint">Save your changes or skip the affected rows before committing.</p>
                  )}
                  <div className="import-wizard-actions">
                    <button
                      type="button"
                      className="import-wizard-primary-btn"
                      onClick={handleCommit}
                      disabled={!canCommit}
                    >
                      {commitMutation.isPending ? "Committing…" : `Commit ${commitCount} row${commitCount === 1 ? "" : "s"}`}
                    </button>
                  </div>
                </>
              )}
            </QueryState>
          </div>
        )}

        {step === "done" && committedSession && (
          <div className="import-wizard-done">
            <p className="import-wizard-done-summary">
              {committedSession.committedCount} expense{committedSession.committedCount === 1 ? "" : "s"} added,{" "}
              {committedSession.skippedCount} skipped.
            </p>
            {committedSession.skippedCount > 0 && committedSession.rows && (
              <details>
                <summary>Why rows were skipped</summary>
                <ul>
                  {committedSession.rows.filter((row) => !row.committedExpenseId).map((row) => (
                    <li key={row.rowIndex}>Row {row.rowIndex + 1} · {skipReason(row)}</li>
                  ))}
                </ul>
              </details>
            )}

            <div className="import-wizard-actions">
              <Link to="/" className="import-wizard-primary-btn import-wizard-link-btn">
                View Expenses
              </Link>
              <button type="button" className="import-wizard-secondary-btn" onClick={resetWizard}>
                Import another file
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default ImportWizard;
