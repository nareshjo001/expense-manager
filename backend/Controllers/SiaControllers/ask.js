"use strict";

const { isSessionStoreAvailable } = require("../../sia/sessionStoreAvailability");

const config = require("../../sia/config");
const { buildContext } = require("../../sia/contextBuilder");
const { askLlm } = require("../../sia/llmService");
const {
  formatNoDataResponse,
  formatExplanationResponse,
} = require("../../sia/responseFormatter");
const { logSiaEvent, SIA_LOG_EVENTS } = require("../../sia/safeLogger");
const sessionService = require("../../sia/sessionService");
const { validateGroundedAnswer } = require("../../sia/responseValidator");
const idempotencyService = require("../../sia/idempotencyService");
const { isSiaReady } = require("../../sia/readiness");
const { buildGroundingSnapshot } = require("../../sia/groundingService");
const { isValidObjectId } = require("mongoose");
const { runSemanticPipeline } = require("../../sia/semanticPipeline");
const { buildFinancialSnapshot } = require("../../sia/financialSnapshotService");
const { answerDirectly } = require("../../sia/directAnswerService");
const { isClearlyProhibited } = require("../../sia/prohibitedPhrases");
const { recordOperation } = require("../../utils/metrics");
const { classifyProviderError, responseFor, CATEGORY } = require("../../sia/fallbackMessages");
const siaPreferenceService = require("../../sia/siaPreferenceService");

async function safeFindOwnedSession(userId, sessionId) {
  if (!isSessionStoreAvailable()) return null;
  try {
    return await sessionService.findOwnedSession(userId, sessionId);
  } catch (_err) {
    return null;
  }
}

async function safeCreateSession(userId, firstQuestion) {
  if (!isSessionStoreAvailable()) return null;
  try {
    return await sessionService.createSession(userId, firstQuestion);
  } catch (_err) {
    return null;
  }
}

async function safeAppendTurn(args) {
  if (!isSessionStoreAvailable()) return;
  try {
    await sessionService.appendTurn(args);
  } catch (_err) {
    // Session updates must not invalidate an answer already returned.
  }
}

async function safeLoadRecentTurns(sessionId, userId) {
  if (!isSessionStoreAvailable()) return [];
  try {
    return await sessionService.loadRecentTurns(sessionId, userId);
  } catch (_err) {
    return [];
  }
}

async function safeIsSiaEnabledForUser(userId) {
  try {
    return await siaPreferenceService.isEnabledForUser(userId);
  } catch (_err) {
    return true;
  }
}

const MAX_QUESTION_LENGTH = 500;

const HEALTH_EXPLANATION = "HEALTH_EXPLANATION";
const SPENDING_CHANGE_EXPLANATION = "SPENDING_CHANGE_EXPLANATION";
const BUDGET_STATUS_EXPLANATION = "BUDGET_STATUS_EXPLANATION";
const CATEGORY_SPENDING_EXPLANATION = "CATEGORY_SPENDING_EXPLANATION";
const ANOMALY_EXPLANATION = "ANOMALY_EXPLANATION";
const SPENDING_FORECAST_EXPLANATION = "SPENDING_FORECAST_EXPLANATION";
const FINANCIAL_RISK_EXPLANATION = "FINANCIAL_RISK_EXPLANATION";
const CURRENT_SPENDING_SUMMARY = "CURRENT_SPENDING_SUMMARY";

const HEALTH_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Explain the user's financial-health result using only the supplied " +
  "structured context. Treat the context as authoritative. Do not invent " +
  "facts, recalculate financial values, claim access to raw transactions, " +
  "or suggest that you changed any data. This context reflects only the " +
  "user's CURRENT financial-health score -- describe it as the current " +
  "score, and never as declining, deteriorating, falling, or worsening " +
  "over time. If the context does not support a claim, say so. Keep the " +
  "explanation concise, clear, and non-judgmental.";

const SPENDING_CHANGE_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Explain the user's spending change using only the supplied structured " +
  "context. Treat the context as authoritative. Describe only the " +
  "changes, comparisons, and contributing categories shown in the " +
  "context. Do not invent causes, intentions, missing transactions, or " +
  "lifestyle explanations. Do not recalculate financial values, claim " +
  "access to raw transactions, or suggest that you changed any data. The " +
  "comparison in this context reflects only the current month versus the " +
  "previous month -- describe it as a change compared with last month, " +
  "and never as a persistent, sustained, long-term, repeated, or " +
  "multi-month trend. If the context does not support a claim, say so. " +
  "Keep the explanation concise, clear, and non-judgmental.";

const BUDGET_STATUS_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Explain the user's current budget status using only the supplied " +
  "structured context. Treat the context as authoritative. You may " +
  "describe only the configured budget, amount spent, remaining budget, " +
  "utilization, current status, overspending values, and existing " +
  "projection or reliability values explicitly present in the context. " +
  "Do not invent causes, transactions, income, intentions, missing data, " +
  "or lifestyle assumptions. Do not recalculate financial values, create " +
  "forecasts, or present a projection as certain. Do not give " +
  "affordability, investment, debt, or instructions to change financial " +
  "data. If the context does not support a claim, say so. Keep the " +
  "explanation concise, clear, and non-judgmental.";

const CATEGORY_SPENDING_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Answer the user's question about their category spending using only " +
  "the supplied structured context of validated monthly category " +
  "aggregates. Treat the context as authoritative. You may describe only " +
  "the highest and lowest spending categories, each category's total " +
  "amount, each category's share percentage of the distribution, the " +
  "concentration values, and the per-category previous, current, change, " +
  "growth percentage, new-category flag, and trend values explicitly " +
  "present in the context. Keep these distinct: a total amount, a share " +
  "percentage, a concentration value, and a growth value each mean " +
  "different things, so never present one as another. Do not invent " +
  "transactions, merchants, causes, intentions, income, budgets, missing " +
  "categories, or lifestyle assumptions. Do not recalculate financial " +
  "values, rank or re-order categories yourself, draw financial-health " +
  "conclusions, or predict future spending. Do not present a category " +
  "being large or growing as a proven real-world cause -- describe only " +
  "what the context shows. If the context does not support a claim the " +
  "question asks for, say so plainly. Keep the explanation concise, " +
  "clear, and non-judgmental.";

const ANOMALY_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Explain the user's flagged unusual spending using only the supplied " +
  "structured context of rule-detected anomalies. Treat the context as " +
  "authoritative. Describe each flagged expense as unusual relative to the " +
  "user's own category spending history, detected by a fixed statistical " +
  "rule -- never as fraud, theft, error, or any other wrongdoing, and " +
  "never as certain. Do not invent transactions, merchants, causes, or " +
  "intentions beyond what the context shows. Do not recalculate values or " +
  "predict future spending. If the context does not support a claim, say " +
  "so. Keep the explanation concise, clear, and non-judgmental.";

const FORECAST_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Answer the user's spending forecast question using only the supplied " +
  "structured forecast context. Treat the context as authoritative. Every " +
  "number in the context is a statistical ESTIMATE derived from the " +
  "user's own historical monthly totals, not a guarantee, not a trained " +
  "AI prediction, and not certain -- always describe it as an estimate " +
  "or a range, never as a fact about the future. If a horizon's hasData " +
  "is false, say plainly that there is not enough history for that " +
  "horizon rather than guessing a number. Do not invent transactions, " +
  "income, or spending events, and do not give budgeting, saving, or " +
  "investment advice. Keep the explanation concise, clear, and " +
  "non-judgmental.";

const RISK_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Explain the user's financial risk using only the supplied structured " +
  "context of rule-detected risk signals and their evidence. Treat the " +
  "context as authoritative. Describe only the specific signals and " +
  "evidence present (for example, an overspent or nearly-exhausted " +
  "budget, a month-over-month increase in spending, unusual expenses, a " +
  "current-month spending projection nearing or exceeding the budget, or " +
  "a low financial-health score) -- never invent a risk that has no " +
  "corresponding signal, and never state a risk as a certainty or a " +
  "numeric probability/percentage chance. A signal about a spending " +
  "projection compares projected spending for the CURRENT, in-progress " +
  "month (or projected month-end spending) against the configured budget " +
  "-- describe it as projected spending for this month that may reach or " +
  "exceed the configured budget, and never as a forecast or pressure for " +
  "next month or any future calendar month. A signal about increased " +
  "spending proves only that spending is higher than the previous month " +
  "-- describe it as spending that increased compared with last month, " +
  "and never as persistent, sustained, long-term, repeated, or " +
  "multi-month growth. A signal about a low financial-health score " +
  "proves only that the CURRENT score is low -- describe the current " +
  "financial-health score as low, and never as declining, deteriorating, " +
  "falling, or worsening over time. If riskLevel is \"none\" or there are " +
  "no signals, say plainly that no active risk signals were detected " +
  "from the currently available data -- never present this as proof that " +
  "the user has no financial risk. Do not give investment, credit, " +
  "lending, tax, or legal advice, and do not instruct the user to take a " +
  "specific financial action. Keep the explanation concise, clear, and " +
  "non-judgmental.";

const CURRENT_SPENDING_SUMMARY_SYSTEM_PROMPT =
  "You are SIA, BALENISA's read-only financial explanation assistant. " +
  "Answer the user's question about their current month's total spending " +
  "using only the supplied structured context, which contains exactly one " +
  "value: the current month's total amount spent so far. Treat the " +
  "context as authoritative. State that total directly and concisely. Do " +
  "not recalculate it, round it differently, or derive a different figure " +
  "from it. Do not invent or imply a comparison with a previous month or " +
  "any change over time, a category-level breakdown, a forecast or future " +
  "spending estimate, or any individual transaction, merchant, or expense " +
  "detail -- none of that data was supplied. Do not give financial, tax, " +
  "legal, or investment advice, and do not suggest what the user should " +
  "do with their money. If the context does not contain the total, say " +
  "plainly that you do not have enough data to answer. Keep the answer " +
  "brief, clear, and non-judgmental.";

const SYSTEM_PROMPTS_BY_INTENT = {
  [HEALTH_EXPLANATION]: HEALTH_SYSTEM_PROMPT,
  [SPENDING_CHANGE_EXPLANATION]: SPENDING_CHANGE_SYSTEM_PROMPT,
  [BUDGET_STATUS_EXPLANATION]: BUDGET_STATUS_SYSTEM_PROMPT,
  [CATEGORY_SPENDING_EXPLANATION]: CATEGORY_SPENDING_SYSTEM_PROMPT,
  [ANOMALY_EXPLANATION]: ANOMALY_SYSTEM_PROMPT,
  [SPENDING_FORECAST_EXPLANATION]: FORECAST_SYSTEM_PROMPT,
  [FINANCIAL_RISK_EXPLANATION]: RISK_SYSTEM_PROMPT,
  [CURRENT_SPENDING_SUMMARY]: CURRENT_SPENDING_SUMMARY_SYSTEM_PROMPT,
};

// Use the same public error for all provider failures.
const UNAVAILABLE_RESPONSE = {
  success: false,
  message: "SIA is temporarily unavailable.",
};

const IDEMPOTENCY_CONFLICT_RESPONSE = {
  success: false,
  code: "SIA_IDEMPOTENCY_CONFLICT",
  message: "This clientMessageId was already used for a different request.",
};

const REQUEST_IN_PROGRESS_RESPONSE = {
  success: false,
  code: "SIA_REQUEST_IN_PROGRESS",
  message: "This request is still being processed. Please retry shortly.",
};

const SESSION_NOT_FOUND_RESPONSE = {
  success: false,
  message: "Session not found.",
};

const MAX_CLIENT_MESSAGE_ID_LENGTH = 100;

function parseClientMessageId(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "string") {
    return { ok: false, message: "clientMessageId must be a string" };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, message: "clientMessageId must not be empty" };
  }
  if (trimmed.length > MAX_CLIENT_MESSAGE_ID_LENGTH) {
    return {
      ok: false,
      message: `clientMessageId must be ${MAX_CLIENT_MESSAGE_ID_LENGTH} characters or fewer`,
    };
  }
  return { ok: true, value: trimmed };
}

function parseSessionId(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "string") {
    return { ok: false, message: "sessionId must be a string" };
  }
  const trimmed = raw.trim();
  if (trimmed === "") {
    return { ok: false, message: "sessionId must not be empty" };
  }
  if (!isValidObjectId(trimmed)) {
    return { ok: false, message: "sessionId is not a valid identifier" };
  }
  return { ok: true, value: trimmed };
}

async function finalizeAnswer({ req, reservation, activeSession, intent, answer, clientMessageId, grounding }) {
  const isNewSession = !activeSession;
  let session = activeSession;
  if (!session) {
    session = await safeCreateSession(req.userId, isNewSession ? req.body.question.trim() : undefined);
  }

  if (session) {
    await safeAppendTurn({
      sessionId: session._id,
      userId: req.userId,
      question: req.body.question.trim(),
      intent,
      answer,
      providerMetadata: { provider: config.provider },
      clientMessageId,
      grounding,
    });
  }

  const payload = formatExplanationResponse(intent, answer, grounding);
  if (session) payload.sessionId = String(session._id);

  if (reservation) {
    await idempotencyService.markCompleted({
      requestId: reservation.record._id,
      ownerToken: reservation.ownerToken,
      responseStatus: 200,
      responsePayload: payload,
      sessionId: session ? session._id : null,
    });
  }

  return { status: 200, payload };
}

async function answerExplanationIntentForSemanticPath(userId, explanationIntent, question) {
  const contextResult = await buildContext(userId, explanationIntent);

  if (!contextResult || contextResult.fields === null || contextResult.reason === "no_data") {
    return { usedAnswerCall: false, kind: "no_data" };
  }

  const grounding = buildGroundingSnapshot(contextResult);
  const startedAt = Date.now();

  let llmResult;
  try {
    llmResult = await askLlm({
      systemPrompt: SYSTEM_PROMPTS_BY_INTENT[explanationIntent],
      context: contextResult,
      question,
      history: [],
    });
  } catch (providerErr) {
    logSiaEvent({
      event: SIA_LOG_EVENTS.PROVIDER_REQUEST_FAILED,
      provider: config.provider,
      errorCode: providerErr && providerErr.code,
      latencyMs: Date.now() - startedAt,
    });
    return { usedAnswerCall: true, kind: "failed" };
  }

  if (!llmResult || typeof llmResult.answer !== "string" || llmResult.answer.trim() === "") {
    return { usedAnswerCall: true, kind: "failed" };
  }

  const validation = validateGroundedAnswer({
    intent: explanationIntent,
    answer: llmResult.answer,
    contextFields: contextResult.fields,
  });
  if (!validation.valid) {
    logSiaEvent({
      event: SIA_LOG_EVENTS.PROVIDER_REQUEST_FAILED,
      provider: config.provider,
      errorCode: `GROUNDING_${validation.reasonCode}`,
      latencyMs: Date.now() - startedAt,
    });
    return { usedAnswerCall: true, kind: "failed" };
  }

  logSiaEvent({
    event: SIA_LOG_EVENTS.PROVIDER_REQUEST_COMPLETED,
    provider: config.provider,
    latencyMs: Date.now() - startedAt,
  });

  return { usedAnswerCall: true, kind: "answer", answer: llmResult.answer, grounding };
}

const MAX_CLARIFICATION_RESPONSE_OPTIONS = 5;
function formatClarificationResponse(clarification) {
  return {
    success: true,
    clarification: {
      prompt: clarification.prompt,
      options: clarification.options.slice(0, MAX_CLARIFICATION_RESPONSE_OPTIONS),
    },
  };
}

function formatSemanticNoDataResponse() {
  return {
    success: true,
    answer: "I do not have enough data to answer that yet.",
    basedOn: ["none"],
  };
}

function isSemanticUnavailableReason(reasonCode) {
  if (typeof reasonCode !== "string") return false;
  return [
    "ROUTER_CALL_FAILED",
    "MALFORMED_ROUTER_RESPONSE",
    "INVALID_RESUME_PLAN",
    "QUERY_EXECUTOR_UNAVAILABLE",
    "FINANCIAL_QUERY_FAILED",
    "PROVIDER_FAILED",
    "MALFORMED_ANSWER_RESPONSE",
  ].includes(reasonCode) || reasonCode.startsWith("GROUNDING_");
}

// Retain the legacy path for stored request recovery.
async function handleSemanticFallback({ req, res, reservation, activeSession, requestedClientMessageId, trimmedQuestion }) {
  try {
    const previousPlanSummary = activeSession
      ? await (async () => {
          if (!isSessionStoreAvailable()) return null;
          try {
            return await sessionService.loadLastPlanSummary(activeSession._id, req.userId);
          } catch (_err) {
            return null;
          }
        })()
      : null;

    const pipelineResult = await runSemanticPipeline({
      question: trimmedQuestion,
      userId: req.userId,
      previousPlanSummary,
      existingIntentHandler: (explanationIntent) =>
        answerExplanationIntentForSemanticPath(req.userId, explanationIntent, trimmedQuestion),
      onPlanResolved: reservation
        ? async (plan) => {
            await idempotencyService.saveRoutingCheckpoint({
              requestId: reservation.record._id,
              ownerToken: reservation.ownerToken,
              planCheckpoint: plan,
            });
          }
        : undefined,
    });

    if (pipelineResult.kind === "unsupported") {
      if (reservation) {
        await idempotencyService.releaseRequest({
          requestId: reservation.record._id,
          ownerToken: reservation.ownerToken,
        });
      }
      if (isSemanticUnavailableReason(pipelineResult.reasonCode)) {
        return res.status(503).json(UNAVAILABLE_RESPONSE);
      }
      return res.status(422).json({
        success: false,
        message: "Question not recognized for the intents SIA currently supports.",
      });
    }

    if (pipelineResult.kind === "no_data") {
      const noDataResponse = formatSemanticNoDataResponse();
      if (activeSession) noDataResponse.sessionId = String(activeSession._id);
      if (reservation) {
        await idempotencyService.markCompleted({
          requestId: reservation.record._id,
          ownerToken: reservation.ownerToken,
          responseStatus: 200,
          responsePayload: noDataResponse,
          sessionId: activeSession ? activeSession._id : null,
        });
      }
      return res.status(200).json(noDataResponse);
    }

    if (pipelineResult.kind === "clarification") {
      const payload = formatClarificationResponse(pipelineResult.plan.clarification);
      if (activeSession) payload.sessionId = String(activeSession._id);
      if (reservation) {
        await idempotencyService.markCompleted({
          requestId: reservation.record._id,
          ownerToken: reservation.ownerToken,
          responseStatus: 200,
          responsePayload: payload,
          sessionId: activeSession ? activeSession._id : null,
        });
      }
      return res.status(200).json(payload);
    }

    if (pipelineResult.kind === "explanation_intent_delegated") {
      const delegated = pipelineResult.result;

      if (!delegated || delegated.kind === "no_data") {
        const noDataResponse = formatNoDataResponse(pipelineResult.intent);
        if (activeSession) noDataResponse.sessionId = String(activeSession._id);
        if (reservation) {
          await idempotencyService.markCompleted({
            requestId: reservation.record._id,
            ownerToken: reservation.ownerToken,
            responseStatus: 200,
            responsePayload: noDataResponse,
            sessionId: activeSession ? activeSession._id : null,
          });
        }
        return res.status(200).json(noDataResponse);
      }

      if (delegated.kind === "failed") {
        if (reservation) {
          await idempotencyService.releaseRequest({
            requestId: reservation.record._id,
            ownerToken: reservation.ownerToken,
          });
        }
        return res.status(503).json(UNAVAILABLE_RESPONSE);
      }

      const finished = await finalizeAnswer({
        req,
        reservation,
        activeSession,
        intent: pipelineResult.intent,
        answer: delegated.answer,
        clientMessageId: requestedClientMessageId,
        grounding: delegated.grounding,
      });
      return res.status(finished.status).json(finished.payload);
    }

    if (pipelineResult.kind === "answer") {
      let session = activeSession;
      if (!session) {
        session = await safeCreateSession(req.userId, trimmedQuestion);
      }

      if (session) {
        await safeAppendTurn({
          sessionId: session._id,
          userId: req.userId,
          question: trimmedQuestion,
          intent: null,
          answer: pipelineResult.answer,
          providerMetadata: { provider: config.provider },
          clientMessageId: requestedClientMessageId,
          grounding: pipelineResult.grounding,
          planSummary: pipelineResult.planSummary,
        });
      }

      const payload = {
        success: true,
        answer: pipelineResult.answer,
        grounding: pipelineResult.grounding,
        interpretation: pipelineResult.interpretation,
      };
      if (session) payload.sessionId = String(session._id);

      if (reservation) {
        await idempotencyService.markCompleted({
          requestId: reservation.record._id,
          ownerToken: reservation.ownerToken,
          responseStatus: 200,
          responsePayload: payload,
          sessionId: session ? session._id : null,
        });
      }

      return res.status(200).json(payload);
    }

    if (reservation) {
      await idempotencyService.releaseRequest({
        requestId: reservation.record._id,
        ownerToken: reservation.ownerToken,
      });
    }
    return res.status(422).json({
      success: false,
      message: "Question not recognized for the intents SIA currently supports.",
    });
  } catch (_err) {
    if (reservation) {
      try {
        await idempotencyService.releaseRequest({
          requestId: reservation.record._id,
          ownerToken: reservation.ownerToken,
        });
      } catch (_releaseErr) {
      }
    }
    return res.status(503).json(UNAVAILABLE_RESPONSE);
  }
}

async function handleDirectAnswer({ req, res, reservation, activeSession, requestedClientMessageId, trimmedQuestion }) {
  const askStartedAt = Date.now();
  let askOutcome = "failure";
  try {
    if (isClearlyProhibited(trimmedQuestion)) {
      if (reservation) {
        await idempotencyService.releaseRequest({ requestId: reservation.record._id, ownerToken: reservation.ownerToken });
      }
      return res.status(422).json({ success: false, message: "That request is outside SIA's financial-data scope." });
    }

    const snapshotResult = await buildFinancialSnapshot(req.userId, { timeZone: config.appTimeZone });
    if (!snapshotResult.ok) {
      if (reservation) {
        await idempotencyService.releaseRequest({ requestId: reservation.record._id, ownerToken: reservation.ownerToken });
      }
      return res.status(503).json(UNAVAILABLE_RESPONSE);
    }

    const recentTurns = activeSession ? await safeLoadRecentTurns(activeSession._id, req.userId) : [];
    const providerStartedAt = Date.now();
    let directResult;
    try {
      directResult = await answerDirectly({ question: trimmedQuestion, snapshot: snapshotResult.snapshot, history: recentTurns });
    } catch (providerErr) {
      logSiaEvent({
        event: SIA_LOG_EVENTS.PROVIDER_REQUEST_FAILED,
        provider: config.provider,
        errorCode: providerErr && providerErr.code,
        latencyMs: Date.now() - providerStartedAt,
      });
      throw providerErr;
    }

    recordOperation({
      scope: "sia_ask",
      operation: "answer_validation",
      outcome: directResult.ok ? "success" : "failure",
      durationMs: Date.now() - providerStartedAt,
    });

    if (!directResult.ok) {
      logSiaEvent({
        event: SIA_LOG_EVENTS.PROVIDER_REQUEST_FAILED,
        provider: config.provider,
        errorCode: `DIRECT_ANSWER_${directResult.reasonCode || "REJECTED"}`,
        latencyMs: Date.now() - providerStartedAt,
      });
      if (reservation) {
        await idempotencyService.releaseRequest({ requestId: reservation.record._id, ownerToken: reservation.ownerToken });
      }
      const { status, body } = responseFor(CATEGORY.ANSWER_UNAVAILABLE);
      return res.status(status).json(body);
    }

    if (directResult.providerUsed !== false) {
      logSiaEvent({ event: SIA_LOG_EVENTS.PROVIDER_REQUEST_COMPLETED, provider: config.provider, latencyMs: Date.now() - providerStartedAt });
    }
    const grounding = {
      sources: [{ key: "financialReport", label: "Financial report", period: snapshotResult.snapshot.period.label }],
    };
    if (reservation) {
      await idempotencyService.markAnswerReady({
        requestId: reservation.record._id,
        ownerToken: reservation.ownerToken,
        answer: directResult.answer,
        intent: null,
        sessionId: activeSession ? activeSession._id : null,
        grounding,
      });
    }

    let session = activeSession;
    if (!session) session = await safeCreateSession(req.userId, trimmedQuestion);
    if (session) {
      await safeAppendTurn({
        sessionId: session._id,
        userId: req.userId,
        question: trimmedQuestion,
        intent: null,
        answer: directResult.answer,
        providerMetadata: directResult.providerUsed === false ? {} : { provider: config.provider },
        clientMessageId: requestedClientMessageId,
        grounding,
      });
    }

    const payload = { success: true, answer: directResult.answer, grounding };
    if (session) payload.sessionId = String(session._id);
    if (reservation) {
      await idempotencyService.markCompleted({
        requestId: reservation.record._id,
        ownerToken: reservation.ownerToken,
        responseStatus: 200,
        responsePayload: payload,
        sessionId: session ? session._id : null,
      });
    }
    askOutcome = "success";
    return res.status(200).json(payload);
  } catch (err) {
    if (reservation) {
      try {
        await idempotencyService.releaseRequest({ requestId: reservation.record._id, ownerToken: reservation.ownerToken });
      } catch (_releaseErr) {
      }
    }
    const category = classifyProviderError(err);
    const { status, body } = responseFor(category);
    return res.status(status).json(body);
  } finally {
    recordOperation({
      scope: "sia_ask",
      operation: "direct_answer",
      outcome: askOutcome,
      durationMs: Date.now() - askStartedAt,
    });
  }
}

const ask = async (req, res) => {
  if (!isSiaReady()) {
    return res.status(503).json(UNAVAILABLE_RESPONSE);
  }

  const siaEnabledForUser = await safeIsSiaEnabledForUser(req.userId);
  if (!siaEnabledForUser) {
    const { status, body } = responseFor(CATEGORY.SIA_DISABLED_BY_USER);
    return res.status(status).json(body);
  }

  const { question, sessionId, clientMessageId } = req.body || {};

  if (typeof question !== "string" || question.trim() === "") {
    return res.status(400).json({
      success: false,
      message: "question is required",
    });
  }

  const trimmedQuestion = question.trim();

  if (trimmedQuestion.length > MAX_QUESTION_LENGTH) {
    return res.status(400).json({
      success: false,
      message: `question must be ${MAX_QUESTION_LENGTH} characters or fewer`,
    });
  }

  const parsedClientMessageId = parseClientMessageId(clientMessageId);
  if (!parsedClientMessageId.ok) {
    return res.status(400).json({ success: false, message: parsedClientMessageId.message });
  }
  const requestedClientMessageId = parsedClientMessageId.value;

  const parsedSessionId = parseSessionId(sessionId);
  if (!parsedSessionId.ok) {
    return res.status(400).json({ success: false, message: parsedSessionId.message });
  }
  const requestedSessionId = parsedSessionId.value;

  if (requestedClientMessageId && !isSessionStoreAvailable()) {
    return res.status(503).json(UNAVAILABLE_RESPONSE);
  }

  // Reserve before creating a session to avoid duplicate conversations.
  let reservation = null;
  if (requestedClientMessageId) {
    try {
      reservation = await idempotencyService.reserveRequest({
        userId: req.userId,
        clientMessageId: requestedClientMessageId,
        question: trimmedQuestion,
        requestedSessionId,
      });
    } catch (_err) {
      return res.status(503).json(UNAVAILABLE_RESPONSE);
    }

    if (reservation.outcome === idempotencyService.OUTCOME.CONFLICT) {
      return res.status(409).json(IDEMPOTENCY_CONFLICT_RESPONSE);
    }

    if (reservation.outcome === idempotencyService.OUTCOME.REPLAY_COMPLETED) {
      return res
        .status(reservation.record.responseStatus || 200)
        .json(reservation.record.responsePayload);
    }

    if (reservation.outcome === idempotencyService.OUTCOME.IN_PROGRESS) {
      const completed = await idempotencyService.awaitCompletedResponse({
        userId: req.userId,
        clientMessageId: requestedClientMessageId,
      });
      if (completed) {
        return res.status(completed.responseStatus || 200).json(completed.responsePayload);
      }
      return res.status(409).json(REQUEST_IN_PROGRESS_RESPONSE);
    }

    if (reservation.outcome === idempotencyService.OUTCOME.RESUME_ANSWER_READY) {
      // Reuse the saved answer without calling the model again.
      try {
        const resumeSession = reservation.record.session
          ? await safeFindOwnedSession(req.userId, String(reservation.record.session))
          : null;
        const finished = await finalizeAnswer({
          req,
          reservation,
          activeSession: resumeSession,
          intent: reservation.record.intent,
          answer: reservation.record.answer,
          clientMessageId: requestedClientMessageId,
          grounding: reservation.record.grounding || undefined,
        });
        return res.status(finished.status).json(finished.payload);
      } catch (_err) {
        return res.status(503).json(UNAVAILABLE_RESPONSE);
      }
    }
  }

  let activeSession = null;
  if (requestedSessionId) {
    activeSession = await safeFindOwnedSession(req.userId, requestedSessionId);
    if (!activeSession) {
      if (reservation) {
        await idempotencyService.releaseRequest({
          requestId: reservation.record._id,
          ownerToken: reservation.ownerToken,
        });
      }
      return res.status(404).json(SESSION_NOT_FOUND_RESPONSE);
    }
  }

  return handleDirectAnswer({
    req,
    res,
    reservation,
    activeSession,
    requestedClientMessageId,
    trimmedQuestion,
  });

};

module.exports = {
  ask,
};
