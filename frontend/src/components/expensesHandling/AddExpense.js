import React, { useState, useEffect, useRef, Suspense, lazy } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useReceiptExpenseSearch } from '../../hooks/queries/useReceiptExpenseSearch';
import { expenseCalendarDay } from '../../utils/expenseCalendarDay';
import { linkReceipt } from '../../api/receiptsApi';
import { receiptLinkSuccessToast } from '../alertsEffects/toastMessages';
import { formatMoney, moneyInput, normalizeExpenseAmount, rupeesToMinor } from '../../utils/money';
import { HiOutlineExclamationCircle } from 'react-icons/hi2';
import { HiOutlineArrowUpTray, HiOutlineCalendarDays, HiOutlineDocumentText, HiSparkles } from 'react-icons/hi2';
import './AddExpense.css';

import Spinner from '../alertsEffects/Spinner';
import { expenseAddSuccessToast, expenseAddErrorToast } from '../alertsEffects/toastMessages';
import { forceReauth } from '../../api/handleApiError';
import { getExpenseEditData } from '../../api/expenseApi';
import { queryClient } from '../../query/queryClient';
import { queryKeys } from '../../query/queryKeys';
import { useAddExpenseMutation } from '../../hooks/mutations/useAddExpenseMutation';
import { useUpdateExpenseMutation } from '../../hooks/mutations/useUpdateExpenseMutation';
import { useSaveMerchantRuleMutation } from '../../hooks/mutations/useSaveMerchantRuleMutation';
import { getAccessToken } from '../../api/sessionClient';
import { merchantRuleSaveSuccessToast, merchantRuleSaveErrorToast } from '../alertsEffects/toastMessages';

const loadBillUpload = () => import(/* webpackChunkName: "bill-upload" */ '../billScanner/BillUpload');
const BillUpload = lazy(loadBillUpload);

const loadNaturalLanguageQuickAdd = () => import(/* webpackChunkName: "sia" */ '../expensesHandling/NaturalLanguageQuickAdd');
const NaturalLanguageQuickAdd = lazy(loadNaturalLanguageQuickAdd);

const sanitizeText = (text = '') => {
    return text
        .trim()
        .replace(/\s+/g, ' ');
};

const normalizeCategory = (category = '') => {
    return sanitizeText(category)
        .toLowerCase()
        .replace(/\b\w/g, c => c.toUpperCase());
};

const formatFieldConfidence = (value) => (typeof value === 'number' ? Math.round(value) : null);

async function linkAndRefreshReceipt(receiptId, expenseId) {
    try {
        const result = await linkReceipt(receiptId, expenseId);
        if (!result?.success) throw new Error("Receipt link not confirmed");
    } finally {
        queryClient.invalidateQueries({ queryKey: queryKeys.receipts.detail(receiptId) });
        queryClient.invalidateQueries({ queryKey: queryKeys.receipts.lists() });
    }
}

const AddExpense = ({ isEdit, setIsEdit, onSuggestRule }) => {
    const [expenseName, setName] = useState('');
    const [expenseCategory, setCategory] = useState('');
    const [expenseAmount, setAmount] = useState('');
    const savedAmount = normalizeExpenseAmount(expenseAmount);
    const [expenseDate, setDate] = useState('');
    const originalDate = useRef(null);
    const [expenseDescription, setDescription] = useState('');
    const [isSpinnerLoading, setIsSpinnerLoading] = useState(false);
    const [isBillUpload, setIsBillUpload] = useState(false);
    const [billData, setBillData] = useState(null);
    const [isQuickAdd, setIsQuickAdd] = useState(false);
    const [dismissDuplicate, setDismissDuplicate] = useState(false);
    const [savedLink, setSavedLink] = useState(null);
    const linking = useRef(false);
    const mounted = useRef(true);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    const location = useLocation();

    useEffect(() => {
        if (location?.state?.receiptData) {
            setBillData(location.state.receiptData);
        }
    }, [location?.state]);

    const billAmount = typeof billData?.expenseAmount === 'number' ? billData.expenseAmount : (Number(billData?.expenseAmount) || null);
    const billName = (billData?.expenseName || '').trim().toLowerCase();
    const billDateStr = expenseCalendarDay(billData?.expenseDate);

    const duplicateCheckQuery = useReceiptExpenseSearch(billDateStr, {
        lookbackDays: 30,
        limit: 30,
        enabled: Boolean(billData && !dismissDuplicate),
    });
    const recentExpenses = React.useMemo(() => duplicateCheckQuery.data?.data || [], [duplicateCheckQuery.data?.data]);

    const duplicateCandidate = React.useMemo(() => {
        if (!billData || dismissDuplicate || !recentExpenses || recentExpenses.length === 0) return null;
        if (billAmount === null && !billName) return null;

        return recentExpenses.find((exp) => {
            const expAmount = typeof exp.expenseAmount === 'number' ? exp.expenseAmount : (Number(exp.expenseAmount) || null);
            const expName = (exp.expenseName || '').trim().toLowerCase();
            const expDateStr = expenseCalendarDay(exp.expenseDate);

            const amountMatch = billAmount !== null && expAmount !== null && rupeesToMinor(expAmount) === rupeesToMinor(billAmount);
            const nameMatch = Boolean(billName && expName && (billName === expName || billName.includes(expName) || expName.includes(billName)));
            const dateMatch = Boolean(billDateStr && expDateStr && billDateStr === expDateStr);

            return (amountMatch && (nameMatch || dateMatch)) || (nameMatch && dateMatch);
        });
    }, [billData, dismissDuplicate, recentExpenses, billAmount, billName, billDateStr]);

    const handleLinkReceiptToExisting = () => {
        if (billData?.receiptId && duplicateCandidate?._id) {
            linkAndRefreshReceipt(billData.receiptId, duplicateCandidate._id)
                .then(() => {
                    receiptLinkSuccessToast();
                    navigate('/receipts');
                })
                .catch((err) => {
                    expenseAddErrorToast({ message: err?.response?.data?.message || 'Failed to link receipt to existing expense.' });
                });
        } else {
            setDismissDuplicate(true);
        }
    };

    const [mlLoading, setMlLoading] = useState(false);
    // Keep the category and its source together.
    const [prediction, setPrediction] = useState(null);
    const mlConfidence = prediction ? prediction.confidence : null;
    const mlPredictedCategory = prediction?.predictedCategory ?? '';
    const mlAbstained = Boolean(prediction?.abstained);
    const isSavedRule = prediction?.source === 'rule';
    const ruleApplies = isSavedRule && normalizeCategory(expenseCategory) === normalizeCategory(mlPredictedCategory);

    // Programmatic names must not trigger a new prediction.
    const programmaticNameRef = useRef(null);

    const addAttemptIdRef = useRef(null);
    const getAddAttemptId = () => {
        if (!addAttemptIdRef.current) {
            addAttemptIdRef.current =
                (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
                    ? crypto.randomUUID()
                    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
        }
        return addAttemptIdRef.current;
    };

    const navigate = useNavigate();

    const addExpenseMutation = useAddExpenseMutation();
    const updateExpenseMutation = useUpdateExpenseMutation();
    const saveMerchantRuleMutation = useSaveMerchantRuleMutation();

    useEffect(() => {
        setPrediction(null);
        setMlLoading(false);
        if (programmaticNameRef.current === expenseName) {
            return;
        }
        programmaticNameRef.current = null;

        if (expenseName.trim().length < 3) {
            return;
        }

        const controller = new AbortController();

        const debounceTimer = setTimeout(async () => {
            try {
                setMlLoading(true);

                const BASE_URL = process.env.REACT_APP_BACKEND_URL?.replace(/\/$/, "");
                if (!BASE_URL) {
                    throw new Error("Missing backend URL");
                }
                const token = getAccessToken();

                const response = await fetch(`${BASE_URL}/ml/predict-category`,
                    {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                            "Authorization": `Bearer ${token}`
                        },
                        body: JSON.stringify({expenseName: expenseName.trim()}),
                        signal: controller.signal
                    }
                );

                if (response.status === 401) {
                    forceReauth();
                    return;
                }

                if (!response.ok) {
                    return;
                }

                const data = await response.json();
                if (controller.signal.aborted) return;

                if (data.predictedCategory) {
                    if (!data.abstained) {
                        // A late prediction must respect a manual choice.
                        setCategory(prev => (prev.trim() === '' ? data.predictedCategory : prev));
                    }
                    const { predictedCategory, confidence, source, abstained } = data;
                    setPrediction({ predictedCategory, confidence, source, abstained });
                }

            } catch (err) {
                if (err.name === "AbortError") {
                    return;
                }
                console.log("ML Prediction Error:", err);
            } finally {
                if (!controller.signal.aborted) setMlLoading(false);
            }
        }, 500);

        return () => {
            clearTimeout(debounceTimer);
            controller.abort();
        };
    }, [expenseName]);

    useEffect(() => {
        const fetchEditExpense = async () => {
            setIsSpinnerLoading(true);

            try {
                const data = await queryClient.fetchQuery({
                    queryKey: queryKeys.expenses.detail(isEdit.expense_id),
                    queryFn: ({ signal }) => getExpenseEditData(isEdit.expense_id, signal),
                });

                if (data.data) {
                    const exp = data.data;
                    programmaticNameRef.current = exp.expenseName || '';
                    setName(exp.expenseName || '');
                    setCategory(exp.expenseCategory ? normalizeCategory(exp.expenseCategory) : '');
                    setAmount(moneyInput(exp, 'expenseAmount'));
                    const day = expenseCalendarDay(exp.expenseDate);
                    originalDate.current = { id: isEdit.expense_id, day, value: exp.expenseDate };
                    setDate(day);
                    setDescription(exp.expenseDescription || '');
                } else {
                    console.error("Fetch failed:", data.message);
                }
            } catch (err) {
                const status = err.response?.status;
                if (status !== 401 && status !== 429 && status !== 409) {
                    console.error("Fetch failed:", err.response?.data?.message || err.message);
                }
            } finally {
                setIsSpinnerLoading(false);
            }
        }
        if (isEdit.enableEdit && isEdit.expense_id) {
            fetchEditExpense();
        }
    }, [isEdit]);

    useEffect(() => {
        if (isEdit.enableEdit) {
            addAttemptIdRef.current = null;
        }
    }, [isEdit.enableEdit]);

    // Keep optional rule details out of browser history.
    const leaveSavedExpense = (rule, receiptDestination) => {
        if (rule) onSuggestRule?.(rule);
        if (receiptDestination) navigate(receiptDestination, { replace: true });
        else navigate('/');
    };

    const finishReceiptLink = async ({ receiptId, expenseId, toastData, rule }) => {
        if (linking.current) return;
        const saved = { receiptId, expenseId, toastData, rule };
        if (!expenseId) {
            setSavedLink({ ...saved, error: "The expense ID was unavailable. Open Receipts to link it manually." });
            return;
        }

        linking.current = true;
        setSavedLink(saved);
        try {
            await linkAndRefreshReceipt(receiptId, expenseId);
        } catch (error) {
            const conflict = error?.response?.data?.errorCode === "ALREADY_LINKED_TO_ANOTHER_EXPENSE";
            setSavedLink({
                ...saved,
                error: conflict
                    ? "This receipt is already linked to another expense. Review it in Receipts."
                    : "We couldn't confirm the receipt link. Retrying will not add another expense.",
            });
            return;
        } finally {
            linking.current = false;
        }
        if (mounted.current) {
            expenseAddSuccessToast(toastData);
            leaveSavedExpense(rule, '/');
        }
    };

    const handleSubmit = (e) => {
        e.preventDefault();
        if (savedLink || linking.current || savedAmount === null) return;
        setIsSpinnerLoading(true);

        const wasMlCorrected = Boolean(mlPredictedCategory) && mlPredictedCategory !== normalizeCategory(expenseCategory);

        const original = originalDate.current;
        const keepDate = isEdit.enableEdit && original && original.id === isEdit.expense_id && original.day === expenseDate;
        const payload = {
            expenseName: sanitizeText(expenseName),
            expenseCategory: normalizeCategory(expenseCategory),
            expenseAmount: savedAmount,
            expenseDate: keepDate ? original.value : expenseDate,
            expenseDescription: sanitizeText(expenseDescription),
            mlPredictedCategory,
            mlConfidence,
            wasMlCorrected,
            mlAbstained
        };

        const mutationCallbacks = {
            onSuccess: (data) => {
                setName('');
                setCategory('');
                setAmount('');
                setDate('');
                setDescription('');
                // Attribute feedback to the submitted expense.
                setPrediction(null);
                setIsEdit({ enableEdit: false, expense_id: '' });
                addAttemptIdRef.current = null;

                const rule = wasMlCorrected
                    ? { merchantName: payload.expenseName, category: payload.expenseCategory }
                    : null;

                const toastData = data?.derivedData?.recoveryPending
                    ? { ...data, message: 'Expense saved. Budget and insights are still refreshing.' }
                    : data;
                if (billData?.receiptId) {
                    finishReceiptLink({ receiptId: billData.receiptId, expenseId: data?.data?._id, toastData, rule });
                    return;
                }

                leaveSavedExpense(rule);
                expenseAddSuccessToast(toastData);
            },
            onError: (error) => {
                // The shared interceptor already handles 401, 429 and 409.
                const status = error.response?.status;
                if (status === 401 || status === 429 || status === 409) {
                    return;
                }

                console.error("Expense submission error:", error);
                if (error.response?.data) {
                    expenseAddErrorToast(error.response.data);
                } else {
                    expenseAddErrorToast({ message: "Unexpected error occurred!" });
                }
            },
            onSettled: () => setIsSpinnerLoading(false),
        };

        if (!isEdit.enableEdit) {
            addExpenseMutation.mutate({ ...payload, id: getAddAttemptId() }, mutationCallbacks);
        } else {
            updateExpenseMutation.mutate({ editID: isEdit.expense_id, payload }, mutationCallbacks);
        }
    };

    const useSuggestionAndSaveRuleHandler = () => {
        if (!mlPredictedCategory) return;
        setCategory(mlPredictedCategory);
        saveMerchantRuleMutation.mutate(
            { merchantName: expenseName, category: mlPredictedCategory },
            {
                onSuccess: () => {
                    merchantRuleSaveSuccessToast();
                },
                onError: (error) => {
                    merchantRuleSaveErrorToast(error.response?.data);
                },
            }
        );
    };

    useEffect(() => {
        if (billData) {
            programmaticNameRef.current = billData.expenseName || '';
            setName(billData.expenseName || '');
            setCategory(billData.expenseCategory || '');
            setAmount(billData.expenseAmount || '');
            setDate(expenseCalendarDay(billData.expenseDate));
            setDescription(billData.expenseDescription || '');
        }
    }, [billData]);

    if (savedLink) {
        return (
            <div className="add-expense-wrapper add-expense-page">
                <div className="add-expense-page-inner">
                    <section className="add-expense" aria-label="Receipt link">
                        {savedLink.error ? (
                            <>
                                <div role="alert">
                                    <h2 className="add-expense-page-title">Expense saved</h2>
                                    <p className="add-expense-page-subtitle">{savedLink.error}</p>
                                </div>
                                {savedLink.expenseId && (
                                    <button type="button" className="submit-btn" onClick={() => finishReceiptLink(savedLink)}>
                                        Retry link
                                    </button>
                                )}
                                <button type="button" className="add-expense-action-btn" onClick={() => leaveSavedExpense(savedLink.rule, '/receipts')}>
                                    Open receipts
                                </button>
                            </>
                        ) : (
                            <p role="status">Expense saved. Linking receipt…</p>
                        )}
                    </section>
                </div>
            </div>
        );
    }

    if(isBillUpload) {
        return (
            <Suspense fallback={<div className="bill-upload-loading" role="status" aria-live="polite">Loading…</div>}>
                <BillUpload setIsBillUpload={setIsBillUpload} setBillData={setBillData} />
            </Suspense>
        );
    }

    if(isQuickAdd) {
        return (
            <Suspense fallback={<div className="bill-upload-loading" role="status" aria-live="polite">Loading…</div>}>
                <NaturalLanguageQuickAdd setIsQuickAdd={setIsQuickAdd} setBillData={setBillData} />
            </Suspense>
        );
    }

    return (
    <>
    {isSpinnerLoading && <Spinner />}
        <div className="add-expense-wrapper add-expense-page">
            <div className="add-expense-page-inner">
            <header className="add-expense-page-header">
                <h2 className="add-expense-page-title">
                    {isEdit.enableEdit ? 'Edit Expense' : 'Add Expense'}
                </h2>
                <p className="add-expense-page-subtitle">
                    {isEdit.enableEdit
                        ? 'Update the details of this expense.'
                        : 'Record your expense manually or choose a faster way to add it.'}
                </p>
            </header>

            <div className="add-expense-quick-actions">
                <div className="add-expense-action-card">
                    <span className="add-expense-action-icon" aria-hidden="true">
                        <HiOutlineDocumentText />
                    </span>
                    <div className="add-expense-action-text">
                        <h3 className="add-expense-action-title">Upload Bill</h3>
                        <p className="add-expense-action-description">
                            Scan a receipt and we'll fill the details automatically.
                        </p>
                    </div>
                    <button
                        className='open-bill-upload-btn add-expense-action-btn'
                        type="button"
                        onClick={() => setIsBillUpload(true)}
                        onMouseEnter={loadBillUpload}
                        onFocus={loadBillUpload}
                        onTouchStart={loadBillUpload}
                    >
                        <HiOutlineArrowUpTray aria-hidden="true" />
                        Upload
                    </button>
                </div>

                <div className="add-expense-action-card">
                    <span className="add-expense-action-icon" aria-hidden="true">
                        <HiSparkles />
                    </span>
                    <div className="add-expense-action-text">
                        <h3 className="add-expense-action-title">Quick Add</h3>
                        <p className="add-expense-action-description">
                            Describe the expense in one sentence (e.g. "Lunch at Subway ₹280 today").
                        </p>
                    </div>
                    <button
                        className='open-bill-upload-btn add-expense-action-btn'
                        type="button"
                        onClick={() => setIsQuickAdd(true)}
                        onMouseEnter={loadNaturalLanguageQuickAdd}
                        onFocus={loadNaturalLanguageQuickAdd}
                        onTouchStart={loadNaturalLanguageQuickAdd}
                    >
                        <HiSparkles aria-hidden="true" />
                        Quick Add
                    </button>
                </div>
            </div>

            <p className="add-expense-divider"><span>Or enter manually</span></p>

            <form className="add-expense" onSubmit={handleSubmit}>
                {
                    duplicateCandidate && !dismissDuplicate && (
                        <div className="receipt-duplicate-detected-banner" role="alert">
                            <div className="duplicate-detected-header">
                                <HiOutlineExclamationCircle className="duplicate-detected-icon" aria-hidden="true" />
                                <strong>Possible Duplicate Expense Detected</strong>
                            </div>
                            <p className="duplicate-detected-text">
                                You already recorded an expense matching this receipt: <strong>{duplicateCandidate.expenseName}</strong> ({formatMoney(duplicateCandidate.expenseAmount)} on {expenseCalendarDay(duplicateCandidate.expenseDate)}).
                            </p>
                            <div className="duplicate-detected-actions">
                                {billData?.receiptId && (
                                    <button
                                        type="button"
                                        className="btn-link-duplicate"
                                        onClick={handleLinkReceiptToExisting}
                                    >
                                        Link Receipt to Existing Expense
                                    </button>
                                )}
                                <button
                                    type="button"
                                    className="btn-dismiss-duplicate"
                                    onClick={() => setDismissDuplicate(true)}
                                >
                                    Keep & Add as New
                                </button>
                            </div>
                        </div>
                    )
                }
                {
                    billData?.needsReview && (
                        <div className="receipt-review-banner" role="status">
                            We couldn't confidently read every field on this receipt. Please double-check the fields below before saving.
                        </div>
                    )
                }

                <div className="field">
                    <label htmlFor="name" className="field-label-flex">
                        <span>Name of the Expense<span className="add-expense-required" aria-hidden="true">*</span></span>
                        {
                            formatFieldConfidence(billData?.fieldConfidence?.expenseName) !== null && (
                                <span
                                    className={`field-confidence${formatFieldConfidence(billData.fieldConfidence.expenseName) < 60 ? ' low' : ''}`}
                                    aria-label={`Receipt OCR confidence for this field: ${formatFieldConfidence(billData.fieldConfidence.expenseName)}%`}
                                >
                                    <span>Receipt confidence</span>
                                    <strong>· {formatFieldConfidence(billData.fieldConfidence.expenseName)}%</strong>
                                </span>
                            )
                        }
                    </label>
                    <input
                        type="text"
                        value={expenseName}
                        id="name"
                        onChange={(e) => {setName(e.target.value)}}
                        placeholder="e.g. Lunch, Electricity Bill, Netflix"
                        required
                    />
                </div>

                <div className="field category-input-wrapper">
                    <div className="category-label-row">
                        <label htmlFor="category" className="category-label">
                            Category
                        </label>
                        <span className="add-expense-required" aria-hidden="true">*</span>

                        {ruleApplies && (
                            <span className="ml-confidence" role="status">Saved rule</span>
                        )}
                        {!isSavedRule && mlConfidence != null && !mlAbstained && (
                            <span className="ml-confidence" aria-label={`ML confidence score: ${mlConfidence}%`}>
                                <span>ML confidence</span>
                                <strong>· {mlConfidence}%</strong>
                            </span>
                        )}
                    </div>
                    <input
                        type="text"
                        value={expenseCategory}
                        id="category"
                        onChange={(e) => {setCategory(e.target.value)}}
                        placeholder="e.g. Food, Travel, Shopping"
                        maxLength={20}
                        required
                    />
                    {
                        mlLoading && (
                            <div className="ml-loading-dots">
                                <span></span>
                                <span></span>
                                <span></span>
                            </div>
                        )
                    }
                    {
                        mlAbstained && mlPredictedCategory && expenseCategory.trim() === '' && (
                            <div className="ml-suggestion" role="status">
                                <span>
                                    Not confident enough to auto-fill — did you mean{' '}
                                    <strong>{mlPredictedCategory}</strong>?
                                </span>
                                <div className="ml-suggestion-actions">
                                    <button
                                        type="button"
                                        className="ml-suggestion-accept-btn"
                                        onClick={() => setCategory(mlPredictedCategory)}
                                    >
                                        Use this
                                    </button>
                                    {/* Apply the suggestion and remember it for this merchant. */}
                                    <button
                                        type="button"
                                        className="ml-suggestion-accept-btn ml-suggestion-save-rule-btn"
                                        onClick={useSuggestionAndSaveRuleHandler}
                                        disabled={saveMerchantRuleMutation.isPending}
                                        title="Use this category and always categorize this merchant this way"
                                    >
                                        Save merchant rule
                                    </button>
                                </div>
                            </div>
                        )
                    }
                </div>

                <div className="add-expense-row">
                <div className="field">
                    <label htmlFor="number" className="field-label-flex">
                        <span>Amount Spent<span className="add-expense-required" aria-hidden="true">*</span></span>
                        {
                            formatFieldConfidence(billData?.fieldConfidence?.expenseAmount) !== null && (
                                <span
                                    className={`field-confidence${formatFieldConfidence(billData.fieldConfidence.expenseAmount) < 60 ? ' low' : ''}`}
                                    aria-label={`Receipt OCR confidence for this field: ${formatFieldConfidence(billData.fieldConfidence.expenseAmount)}%`}
                                >
                                    <span>Receipt confidence</span>
                                    <strong>· {formatFieldConfidence(billData.fieldConfidence.expenseAmount)}%</strong>
                                </span>
                            )
                        }
                    </label>
                    <div className="add-expense-input-group">
                        <span className="add-expense-input-addon" aria-hidden="true">₹</span>
                        <input
                            type="number"
                            value={expenseAmount}
                            id="number"
                            onChange={(e) => {setAmount(e.target.value)}}
                            placeholder="Enter amount"
                            min={0.005}
                            step="any"
                            aria-describedby="expense-amount-hint"
                            required
                        />
                    </div>
                    <small id="expense-amount-hint" aria-live="polite">
                        {expenseAmount !== '' && savedAmount === null && 'Enter an amount that rounds to at least ₹0.01 and fits in whole paise.'}
                        {savedAmount !== null && savedAmount !== Number(expenseAmount) && `Will save as ${formatMoney(savedAmount)}`}
                    </small>
                </div>

                <div className="field">
                    <label htmlFor="date" className="field-label-flex">
                        <span>Date Spent<span className="add-expense-required" aria-hidden="true">*</span></span>
                        {
                            formatFieldConfidence(billData?.fieldConfidence?.expenseDate) !== null && (
                                <span
                                    className={`field-confidence${formatFieldConfidence(billData.fieldConfidence.expenseDate) < 60 ? ' low' : ''}`}
                                    aria-label={`Receipt OCR confidence for this field: ${formatFieldConfidence(billData.fieldConfidence.expenseDate)}%`}
                                >
                                    <span>Receipt confidence</span>
                                    <strong>· {formatFieldConfidence(billData.fieldConfidence.expenseDate)}%</strong>
                                </span>
                            )
                        }
                    </label>
                    <div className="add-expense-input-group">
                        <span className="add-expense-input-addon" aria-hidden="true">
                            <HiOutlineCalendarDays />
                        </span>
                        <input
                            type="date"
                            id="date"
                            value={expenseDate}
                            onChange={(e) => { setDate(e.target.value) }}
                            required
                        />
                    </div>
                </div>
                </div>

                <div className="field">
                    <label htmlFor="description">Description <span className="optional-add">(optional)</span></label>
                    <input
                        type="text"
                        value={expenseDescription}
                        id="description"
                        onChange={(e) => {setDescription(e.target.value)}}
                        placeholder="Add a note (e.g. at cafe with friends)"
                        maxLength={25}
                    />
                </div>

                <button className="submit-btn" type="submit">
                    {isEdit.enableEdit ? "Update Expense" : "Add Expense"}
                </button>
            </form>
            </div>
        </div>
    </>
    )
}

export default AddExpense;
