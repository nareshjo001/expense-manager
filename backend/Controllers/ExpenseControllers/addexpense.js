const { moneyResponse } = require('../../utils/moneyView');
const { normalizeExpenseAmount, readRupees } = require('../../utils/money');
const { UserModel, ExpenseModel, MlFeedbackModel } = require('../../config/Schemas');
const { clearUserExpenseCache } = require('../../utils/expenseCache');
const { synchronizeAfterMutation, reserve, abandon } = require('../../Services/syncRecoveryService');
const { normalizeCategory } = require('../../utils/categoryNormalization');
const { logEvent } = require('../../utils/logger');
const { annotateRecurringState } = require('../../Services/RecurringServices/recurringStateService');
const axios = require("axios");
const { buildMlServiceUrl, mlOperationsHeaders, callMlService } = require('../../utils/mlServiceClient');

const INVALID_CATEGORY_RESPONSE = {
  success: false,
  message: 'Expense category is required and must be a valid, non-empty value.',
  errorCode: 'INVALID_CATEGORY',
};

const normalizeOptionalBoolean = (value) => {
  if (value === undefined || value === null || value === '') {
    return { valid: true, value: undefined };
  }
  if (value === true || value === 'true') {
    return { valid: true, value: true };
  }
  if (value === false || value === 'false') {
    return { valid: true, value: false };
  }
  return { valid: false };
};

const INVALID_WAS_ML_CORRECTED_RESPONSE = {
  success: false,
  message: 'wasMlCorrected must be a boolean value.',
  errorCode: 'INVALID_WAS_ML_CORRECTED',
};

const INVALID_ML_ABSTAINED_RESPONSE = {
  success: false,
  message: 'mlAbstained must be a boolean value.',
  errorCode: 'INVALID_ML_ABSTAINED',
};

const isSameExpensePayload = (stored, incoming) => {
  if (!stored) return false;

  const nameMatches =
    String(stored.expenseName ?? '').trim() === String(incoming.expenseName ?? '').trim();
  const storedCategory = normalizeCategory(stored.expenseCategory);
  const incomingCategory = normalizeCategory(incoming.expenseCategory);
  const categoryMatches = storedCategory !== null && storedCategory === incomingCategory;
  const amountMatches = normalizeExpenseAmount(stored.expenseAmount ?? readRupees(stored, 'expenseAmount')) === incoming.expenseAmount;

  const storedDate = new Date(stored.expenseDate);
  const incomingDate = new Date(incoming.expenseDate);
  const dateMatches =
    !Number.isNaN(storedDate.getTime()) &&
    !Number.isNaN(incomingDate.getTime()) &&
    storedDate.getTime() === incomingDate.getTime();

  return nameMatches && categoryMatches && amountMatches && dateMatches;
};

const IDEMPOTENCY_CONFLICT_RESPONSE = {
  success: false,
  message: 'A different expense was already submitted with this request identifier.',
  errorCode: 'IDEMPOTENCY_KEY_CONFLICT',
};

const buildReplayResponse = async (userId, existingExpense, requestId) => {
  await recordExpenseFeedback(existingExpense, requestId);
  const derivedData = await synchronizeAfterMutation({
    userId,
    budgetDates: [existingExpense.expenseDate],
  });

  // A replay must reflect any recurring changes since the original request.
  const annotatedExpense = await annotateRecurringState(userId, existingExpense);

  return {
    message: 'Expense Created Successfully',
    success: true,
    data: annotatedExpense,
    derivedData,
    replayed: true,
  };
};

const deriveMlCorrection = (mlPredictedCategory, normalizedExpenseCategory) => {
  const predicted = normalizeCategory(mlPredictedCategory);

  if (!predicted) {
    return { hasPrediction: false, corrected: false };
  }

  return { hasPrediction: true, corrected: predicted !== normalizedExpenseCategory };
};

const deriveMlOutcome = (abstained, corrected) => {
  if (abstained) {
    return corrected ? 'abstained' : 'viewed';
  }
  return corrected ? 'corrected' : 'accepted';
};

// Use the confirmed expense ID to deduplicate feedback across retries.
const recordExpenseFeedback = async (expense, requestId) => {
  if (!expense.mlFeedbackExpected || !expense._id) return;

  try {
    const { hasPrediction, corrected } = deriveMlCorrection(
      expense.mlPredictedCategory, expense.expenseCategory
    );
    if (!hasPrediction) return;
    const abstained = expense.wasMlAbstained === true;
    const feedback = new MlFeedbackModel({
      _id: expense._id,
      expenseId: expense._id,
      userId: expense.userId,
      expenseName: expense.expenseName,
      predictedCategory: expense.mlPredictedCategory,
      actualCategory: expense.expenseCategory,
      confidence: expense.mlConfidence,
      corrected,
      abstained,
      outcome: deriveMlOutcome(abstained, corrected),
      status: corrected ? 'pending' : null,
    });
    await feedback.save();
  } catch (error) {
    if (error?.code === 11000 && error.keyPattern?._id === 1) return;
    logEvent({ level: 'warn', scope: 'ml', event: 'expense_feedback_save_failed',
      requestId, errorName: error?.name, errorCode: error?.code });
  }
};

const addExpense = async (req, res) => {
  let ownerUserId = null;
  let budgetReservations = [];
  let reportReservation = null;
  let writeStatus = "not-dispatched";

  try {
    const { id, expenseName, expenseCategory, expenseDate, expenseDescription, mlPredictedCategory, mlConfidence, wasMlCorrected, mlAbstained } = req.body;

    const expenseAmount = normalizeExpenseAmount(req.body.expenseAmount);
    if (expenseAmount === null) {
      return res.status(400).json({
        success: false, errorCode: 'INVALID_AMOUNT',
        message: 'Enter an expense that rounds to at least ₹0.01 and fits in whole paise.',
      });
    }

    const user = await UserModel.findById(req.userId);
    if (!user) {
      return res.status(401).json({ message: 'User does not exist', success: false });
    }
    ownerUserId = user._id;

    const normalizedCategory = normalizeCategory(expenseCategory);
    if (normalizedCategory === null) {
      return res.status(400).json(INVALID_CATEGORY_RESPONSE);
    }

    const wasMlCorrectedResult = normalizeOptionalBoolean(wasMlCorrected);
    if (!wasMlCorrectedResult.valid) {
      return res.status(400).json(INVALID_WAS_ML_CORRECTED_RESPONSE);
    }
    const normalizedWasMlCorrected = wasMlCorrectedResult.value;

    const mlAbstainedResult = normalizeOptionalBoolean(mlAbstained);
    if (!mlAbstainedResult.valid) {
      return res.status(400).json(INVALID_ML_ABSTAINED_RESPONSE);
    }
    const normalizedMlAbstained = mlAbstainedResult.value ?? false;

    // Check for retries before reserving work or calling the model.
    const existingById = await ExpenseModel.findOne({ userId: user._id, id }).lean();
    if (existingById) {
      if (isSameExpensePayload(existingById, { expenseName, expenseCategory: normalizedCategory, expenseAmount, expenseDate })) {
        const replayResponse = await buildReplayResponse(user._id, existingById, req.requestId);
        return res.status(201).json(replayResponse);
      }
      return res.status(409).json(IDEMPOTENCY_CONFLICT_RESPONSE);
    }

    let finalDescription = expenseDescription;
    
    if (!expenseDescription || expenseDescription.trim() === '') {
        try {
            const response = await callMlService("generate-description", () =>
              axios.post(
                buildMlServiceUrl("/generate-description"),
                {
                    expenseName,
                    expenseCategory: normalizedCategory,
                    expenseAmount
                },
                { timeout: 5000, headers: mlOperationsHeaders(req.requestId) }
              )
            );

            finalDescription = response.data.description;
        } catch (mlErr) {
            logEvent({ level: 'warn', scope: 'ml', event: 'description_generation_failed', requestId: req.requestId, errorName: mlErr && mlErr.name, fallback: 'empty_description' });
            finalDescription = "";
        }
    }

    // Check eligibility before Mongoose fills in defaults.
    const expectsFeedback = mlConfidence !== undefined && Boolean(normalizeCategory(mlPredictedCategory));

    const newExpense = new ExpenseModel({
        userId: user._id,
        id,
        expenseName,
        expenseCategory: normalizedCategory,
        expenseAmount,
        expenseDate,
        expenseDescription: finalDescription,
        mlPredictedCategory,
        mlConfidence,
        wasMlCorrected: normalizedWasMlCorrected,
        wasMlAbstained: normalizedMlAbstained,
        ...(expectsFeedback && { mlFeedbackExpected: true })
    });

    const reserved = await reserve({
      userId: user._id,
      budgetDates: [newExpense.expenseDate],
      reserveReport: true,
    });
    budgetReservations = reserved.budgetReservations;
    reportReservation = reserved.reportReservation;

    writeStatus = "dispatched-ambiguous";
    try {
      await newExpense.save();
      writeStatus = "committed";
    } catch (saveErr) {
      if (saveErr && saveErr.code === 11000) {
        writeStatus = "no-write";
        await abandon({
          userId: user._id,
          budgetTokens: budgetReservations.map((r) => r.token),
          reportToken: reportReservation && reportReservation.token,
        }).catch(() => {});

        const winner = await ExpenseModel.findOne({ userId: user._id, id }).lean();
        if (winner && isSameExpensePayload(winner, { expenseName, expenseCategory: normalizedCategory, expenseAmount, expenseDate })) {
          const replayResponse = await buildReplayResponse(user._id, winner, req.requestId);
          return res.status(201).json(replayResponse);
        }
        return res.status(409).json(IDEMPOTENCY_CONFLICT_RESPONSE);
      }
      // An ambiguous save may have committed, so leave recovery pending.
      throw saveErr;
    }

    await recordExpenseFeedback(newExpense, req.requestId);

    await clearUserExpenseCache(user._id);

    const derivedData = await synchronizeAfterMutation({
      userId: user._id,
      budgetDates: [newExpense.expenseDate],
      budgetTokens: budgetReservations.map((r) => r.token),
      reportToken: reportReservation && reportReservation.token,
    });

    res.status(201).json({
      message: 'Expense Created Successfully',
      success: true,
      data: moneyResponse(newExpense, ['expenseAmount']),
      derivedData,
      replayed: false,
    });

  } catch (err) {
    const canSafelyAbandon = writeStatus === "not-dispatched" || writeStatus === "no-write";
    if (
      ownerUserId &&
      canSafelyAbandon &&
      (budgetReservations.length > 0 || (reportReservation && reportReservation.token))
    ) {
      await abandon({
        userId: ownerUserId,
        budgetTokens: budgetReservations.map((r) => r.token),
        reportToken: reportReservation && reportReservation.token,
      }).catch(() => {});
    }

    logEvent({ level: 'error', scope: 'expense', event: 'add_expense_failed', requestId: req.requestId, errorName: err && err.name, errorCode: err && err.code });
    res.status(500).json({ message: 'Internal Server Error', success: false });
  }
};

module.exports = { addExpense };
