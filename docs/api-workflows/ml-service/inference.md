[Machine learning service](README.md) / [API guides](../README.md)

# Prediction and description generation

- [Proxy requests from the backend](#proxy-requests-from-the-backend)
- [Connect the entry form](#connect-the-entry-form)
- [Predict a category](#predict-a-category)
- [Trace a prediction](#trace-a-prediction)
- [Generate a description](#generate-a-description)

## Proxy requests from the backend

Reference ML-API-11

The Express endpoint itself — a distinct, separately-mounted route from ML-API-08's `POST /predict-category` on the FastAPI service. Created during the repository-wide API coverage gate: previously this route's behaviour was described only inside ML-FLOW-09, which documents the wider backend-to-FastAPI integration and is not a substitute for this route's own API document.

Authenticates and time-bounds the frontend's category-prediction request before forwarding it to the ML service, translating the ML service's response (or its absence) into one of four well-defined backend response shapes.

### Endpoint and method

`POST /ml/predict-category` — `backend/Routes/ml.router.js`, mounted via `app.use("/ml", apiLimiter, mlRouter)` (`server.js:91`).

| | |
|---|---|
| **Method** | `POST` |
| **Path** | `/ml/predict-category` |
| **Middleware order** | `apiLimiter` → `verifyToken` → route handler |
| **Auth** | Required — Bearer JWT |
| **Rate limiting** | `apiLimiter`, shared with `/expense`, `/bills`, `/report`, `/chart`, `/income` |
| **Downstream timeout** | `PREDICT_TIMEOUT_MS = 5000` on the call to ML-API-08 |

### Request schema and validation

```jsonc
{ "expenseName": "coffee at" }
```

`expenseName` is read from `req.body` with no schema library — a single `if (!expenseName)` truthiness check. No length limit, no type check beyond the truthiness test (a non-string truthy value, e.g. a number, would pass this check and be forwarded to the ML service as-is).

### Route/dependency order

| Layer | File | Function | Purpose |
|---|---|---|---|
| Middleware | `backend/server.js` | `apiLimiter` | Rate limiting, applied at the mount |
| Middleware | `backend/Middlewares/Auth.js` | `verifyToken` | JWT check, sets `req.userId` |
| Route | `backend/Routes/ml.router.js` | `router.post("/predict-category", verifyToken, async (req,res) => {...})` | Validation, downstream call, response translation |
| Downstream | `ml-service/app.py` | `POST /predict-category` (ML-API-08) | The actual prediction |

### Handler behaviour

```js
router.post("/predict-category", verifyToken, async (req, res) => {
    const { expenseName } = req.body;
    if (!expenseName) return res.status(400).json({ success: false, message: "expenseName is required" });

    const response = await axios.post(buildMlServiceUrl("/predict-category"),
        { expenseName }, { timeout: PREDICT_TIMEOUT_MS, headers: mlOperationsHeaders() });

    return res.status(200).json(response.data);
    // catch block: three-way branch
});
```

The success path forwards ML-API-08's response body **verbatim** — including the case where ML-API-08 itself returns `{"error": ...}` with its own `200` (see ML-API-08). This proxy does not inspect the body for an `error` key, so a "no model loaded" condition is forwarded to the frontend as if it were a successful prediction containing an `error` field, not as a `503`.

### Model/data dependencies

None directly — this route holds no model state itself. It is a pure pass-through to whichever `RuntimeSnapshot` ML-API-08 currently has loaded.

### Response schema

| Case | Status | Body |
|---|---|---|
| `expenseName` missing | `400` | `{ success: false, message: "expenseName is required" }` |
| ML service responds 2xx | `200` | ML-API-08's response body, forwarded verbatim (may itself contain `{"error": ...}` per ML-API-08's own behaviour) |
| ML service unreachable / timed out (`error.response` absent) | `503` | `{ success: false, message: "Prediction service unavailable" }` |
| ML service responds 4xx | same status as ML-API-08 | ML-API-08's error body, forwarded, or a generic fallback if the body is absent |
| Anything else (ML service 5xx, unexpected exception) | `500` | `{ success: false, message: "Prediction service unavailable" }` |

### Confirmed caller

**Yes** — `frontend/src/components/expensesHandling/AddExpense.js`, via a 500ms-debounced `useEffect` on `expenseName` changes (skipping inputs under 3 characters and programmatic name changes, the latter shared with API-09's edit-hydration ref write). This is the only confirmed caller; no other backend or frontend code path calls this route.

### Success path

`expenseName` present → JWT valid → `axios.post` to ML-API-08 with a 5000ms timeout → ML service responds 2xx → body forwarded verbatim as `200`.

### Failure paths and status codes

The `catch` block distinguishes three cases, confirmed by direct inspection of `ml.router.js`:

1. **`error.response` is absent** (timeout, DNS failure, connection refused — the ML service never answered) → `503`, `"Prediction service unavailable"`. This is the only case that reflects the ML service actually being down.
2. **`error.response.status` is 4xx** → the ML service's own status and body are forwarded as-is, not masked as a backend failure.
3. **Anything else** (ML service 5xx, or an unexpected error) → generic `500` with the same `"Prediction service unavailable"` message as case 1 — a caller cannot distinguish "the ML service was unreachable" from "the ML service returned a 5xx" from the response body alone; only the status code differs (503 vs 500).

### Concurrency behaviour

Stateless per request — no shared mutable state in this handler. Each call opens its own `axios.post`; concurrent requests are independent.

### Security/privacy behaviour

`verifyToken` gates the user request, and the proxy attaches `X-ML-Operations-Token` via `mlOperationsHeaders()` for the FastAPI call. ML-API-08 independently validates the shared token before inference; it fails closed with `503` if the ML service token is unset and returns `401` for a missing or invalid token.

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Frontend | `frontend/src/components/expensesHandling/AddExpense.js` | debounced `useEffect` | Trigger |
| Server mount | `backend/server.js` | `app.use("/ml", apiLimiter, mlRouter)` | Rate limiter ahead of the router |
| Auth | `backend/Middlewares/Auth.js` | `verifyToken` | JWT check |
| Route | `backend/Routes/ml.router.js` | `router.post("/predict-category", ...)` | Validation, proxy, response translation |
| Downstream | `ml-service/app.py` | `predict()` (ML-API-08) | The actual prediction |

### Current implementation observations

1. **A successful-looking `200` can contain an internal ML failure.** Because this proxy forwards ML-API-08's body verbatim without inspecting it for an `error` key, "no model is currently loaded" and a genuine successful prediction are indistinguishable from the HTTP status alone — confirmed by comparing this handler's success branch (`return res.status(200).json(response.data)`, no body inspection) against ML-API-08's own confirmed behaviour of returning `{"error": ...}` with `200`.
2. **Validation is a single truthiness check**, not a schema. `expenseName: 0` or `expenseName: false` would fail the check (falsy), but any other non-empty-string truthy value is forwarded to the ML service unvalidated as to type.
3. **503 and 500 share an identical message body**, `"Prediction service unavailable"` — only the status code distinguishes "ML service unreachable" from "ML service returned a 5xx or something else broke," which limits what a caller can act on without also reading the status code.
4. Cross-referenced, not duplicated: the wider backend-to-ML round trip (including feedback persistence and retraining triggers, which this route does not touch) is documented once in **ML-FLOW-09**, not repeated here.

## Connect the entry form

Reference ML-FLOW-09

The full user-facing round trip: typing an expense name, through the Node backend, into the FastAPI ML service, and back — spanning two runtimes without introducing any new HTTP endpoint.

Documents how category prediction, description generation, feedback capture, and the retraining trigger connect across `backend/` and `ml-service/` as one coherent user experience, without duplicating any already-documented backend API.

> **Not a substitute for endpoint-level documentation.** The backend's `POST /ml/predict-category` proxy route has its own dedicated API document, **[ML-API-11](#proxy-requests-from-the-backend)**, added during the repository-wide API coverage gate. This flow document describes the wider round trip these endpoints participate in; it does not itself count as coverage for any individual endpoint.

### Trigger

A user typing an expense name in `AddExpense.js`, through to the daily cron threshold check — this flow spans the entire user session, not one request.

### Initial state

An authenticated user (per the Authentication module's `verifyToken` middleware) on the expense-creation form.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Frontend | `frontend/src/components/expensesHandling/AddExpense.js` | debounced `useEffect` | Prediction trigger + category prefill |
| Backend proxy | `backend/Routes/ml.router.js` | `POST /predict-category` (**ML-API-11**, its own document) | Auth + timeout + error translation, calls ML-API-08 |
| Backend controller | `backend/Controllers/ExpenseControllers/addexpense.js` | `addExpense` | Description generation (ML-API-09) + feedback write + persistence |
| Backend schema | `backend/config/Schemas.js` | `MlFeedbackSchema` | `mlfeedbacks` collection definition |
| Backend cron | `backend/cron/feedbackCollector.js` | node-cron job | Threshold check + retrain trigger (ML-API-10) |

### Data/artifact movement

Typed text → backend proxy → ML-API-08 → predicted category displayed in the form (not yet
persisted). On submit: an `MlFeedbackModel` document (if predicted and a genuine correction
occurred) is written to MongoDB `mlfeedbacks` **first**, then the `Expense` document is written
— two separate, sequential `await`-ed `.save()` calls inside one Express request handler, with
**no MongoDB session or transaction** wrapping them (confirmed: no `mongoose.startSession()`,
`session.withTransaction()`, or any transaction-related call anywhere in `addexpense.js`).
Later: `mlfeedbacks` (status `pending`, ≥ 100) → ML-API-10 → the entire ML-FLOW-07 pipeline,
which eventually reads this same collection back in ML-FLOW-03.

### State transitions

`MlFeedbackModel.status`: created as `pending` (if `mlCorrected` is true) or `null` (if the user accepted the prediction as-is — no correction, so no feedback value) — its onward `pending → reserved → trained`/`needs_review` transitions belong to ML-FLOW-03, not this flow.

### Success path

Debounced prediction request → category pre-filled → user submits (accepting or overriding) → description generated server-side if blank → feedback document written if a correction occurred → expense persisted → (later, independently) cron threshold met → retrain triggered.

**Only new-expense creation feeds the feedback loop.** `deriveMlCorrection()` and the
`MlFeedbackModel` write exist solely inside `addexpense.js`'s `addExpense` controller.
`editExpense.js` (`PUT`, backing expense edits) and `geteditexpense.js` (`GET`, backing the
edit form) were both read directly for this audit: neither imports `MlFeedbackModel`, neither
references `mlPredictedCategory`/`mlConfidence`/`wasMlCorrected`, and neither calls
`deriveMlCorrection`. **Confirmed: correcting a category at edit time never produces a
training-feedback document** — only a correction made at the moment of expense creation does.

### Rejection/failure path

- Prediction unreachable/timeout: backend returns 503 to the frontend; the category field simply stays unfilled — the user can still type a category manually. Expense creation is entirely unaffected.
- Description generation fails: backend catches locally (its own dedicated `try/catch` around the `axios.post` call, lines 49-64), `finalDescription = ""`, expense creation proceeds unblocked (see the confirmed logging discrepancy noted in ML-API-09).
- **Feedback-write failure blocks expense creation.** `await mlFeedback.save()` (`addexpense.js:107`) is **not** wrapped in its own `try/catch` — it sits directly inside the controller's single outer `try` block, ahead of `await newExpense.save()` (line 111). If `mlFeedback.save()` throws (a Mongoose validation error — `status` is an enum, `expenseName`/`predictedCategory`/`actualCategory` are `required` — a duplicate-key error, or a transient MongoDB write failure), the exception propagates straight to the controller's outer `catch`, which returns `500 Internal Server Error` and **never reaches `newExpense.save()`**. Confirmed by direct inspection of `addexpense.js:85-111`: there is no dedicated `try/catch` isolating the feedback write the way the description-generation call has one.
- Retrain trigger fails (503 from ML-API-10): the cron logs it as an expected transient condition and simply waits for the next scheduled run — the pending-feedback count is still there.

### Concurrency controls

None specific to this integration flow beyond what each underlying endpoint already provides (ML-API-08's snapshot read, ML-API-10's MongoDB lock).

### Persistence effects

One `MlFeedbackModel` document per expense creation where a prediction was made and corrected; one `Expense` document per creation, always, regardless of any ML outcome above.

### Runtime/in-memory effects

None beyond what ML-API-08/09/10 individually cause.

### Recovery behaviour

Not applicable at the integration level — each underlying call is independently resilient (backend-side try/catch, cron-side 503 tolerance); there is no cross-call recovery mechanism specific to this flow.

### Backend/frontend impact

This *is* the backend/frontend impact — the entire flow exists to connect the ML service's predictions to the user-visible expense form and the eventual retraining loop.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Frontend | `frontend/src/components/expensesHandling/AddExpense.js` | debounced prediction call | Trigger |
| Backend | `backend/Routes/ml.router.js` | `POST /predict-category` | Proxy to ML-API-08 |
| Backend | `backend/Controllers/ExpenseControllers/addexpense.js` | `addExpense`, `deriveMlCorrection` | Description call, feedback write, persistence |
| Backend | `backend/config/Schemas.js` | `MlFeedbackSchema` | Feedback collection schema |
| Backend | `backend/cron/feedbackCollector.js` | node-cron job | Retrain trigger |

### Confirmed limitations

- **Protected backend→ML calls carry the shared operations token.** `predict-category`, `generate-description`, `retrain-model`, and spending-forecast requests use `mlOperationsHeaders()` to send `X-ML-Operations-Token`; `/ping` probes `GET /` without a token because it is a health check.
- **Prediction is a UI convenience, never a gate.** The backend's own `addExpense` controller never calls `/predict-category` itself; only the frontend does, before submission. Expense creation proceeds identically whether prediction succeeded, failed, or was never attempted.
- **A feedback-write failure blocks expense creation — an asymmetry with description generation.** `addexpense.js` gives the description-generation call (ML-API-09) its own `try/catch` specifically so a failure there cannot block the save; no equivalent isolation exists around `mlFeedback.save()`. A Mongoose validation error, duplicate key, or transient MongoDB failure on the feedback write returns `500` to the user and the expense is **never persisted**, even though the expense data itself was entirely valid.
- **Feedback and expense persistence are not atomic.** Both are plain sequential `.save()` calls with no MongoDB transaction — confirmed no `mongoose.startSession()`/`withTransaction()` anywhere in `addexpense.js`. A crash or connection loss between the two `await` calls would leave a `pending` feedback document with no corresponding expense ever created.
- **The correction loop only starts at creation time, never at edit time.** Confirmed by direct inspection of `editExpense.js` and `geteditexpense.js`: neither imports `MlFeedbackModel` nor calls `deriveMlCorrection`. Correcting a mispredicted category after the fact, via the edit form, has no effect on future training data — only a correction made in the same request that creates the expense does.
- **The correction loop is real but indirect.** A user's correction becomes future training data only after the daily cron's threshold (≥ 100 pending documents) is met and the resulting retrain run fully activates — there is no immediate, per-correction feedback into predictions.
- **SIA is confirmed absent from this integration.** No file under `backend/`, `frontend/`, or `ml-service/` involved in this flow references an SIA (Smart Insights / Spending Insights Assistant) component — consistent with the Report module's own confirmed finding that no ML/SIA dependency exists anywhere in its analyzers. SIA remains out of scope for this audit and undocumented, not merely unmentioned.
- **Cross-references, not duplicated documentation.** The backend's `verifyToken` middleware, `Expense` persistence semantics, and `MlFeedbackSchema`'s exact field list are already-documented backend concerns (Authentication and Expense modules) and are not re-documented here beyond what this integration needs.

## Predict a category

Reference ML-API-08

Classifies one expense description into a category — the only endpoint the frontend indirectly drives, and the only workflow ML-FLOW-01 (the prediction pipeline) feeds.

Returns a predicted expense category and confidence score for a raw text description, using whichever model is currently loaded in this process.

### Endpoint and method

`POST /predict-category` — `app.py:519`, `@app.post("/predict-category")`.

### Request schema and validation

```python
class PredictionRequest(BaseModel):
    expenseName: str
```

Pydantic enforces `expenseName` is present and a string (FastAPI returns 422 automatically otherwise). No length limit, no emptiness check, no non-string coercion guard beyond Pydantic's own type checking.

### Route/dependency order

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `predict()` | Delegates directly to the predictor |
| Service | `ml-service/inference/predictor.py` | `predict_category()` | Full pipeline, catches all exceptions internally |
| Runtime | `ml-service/inference/predictor_manager.py` | `predictor_manager.get_snapshot()` | Snapshot acquisition (see ML-FLOW-01) |

### Handler/service behaviour

```python
@app.post("/predict-category")
def predict(data: PredictionRequest):
    return predict_category(data.expenseName)
```

Full pipeline detailed in **ML-FLOW-01**. Every internal exception is caught inside `predict_category()` and returned as `{"error": str(e)}` — **with HTTP 200**, not a 5xx.

### Model/data dependencies

One process-wide `RuntimeSnapshot` (model + vectorizer + label encoder), shared by every caller — not per-user. If no snapshot is loaded (`predictor_manager.initialize()` never ran or fully failed), returns `{"error": "no model is currently loaded"}`, still 200.

### Response schema

Success: `{"expenseName": str, "cleanedText": str, "predictedCategory": str, "confidence": float}`.
Internal failure: `{"error": str}` — same 200 status.

### Confirmed caller

**Yes** — `backend/Routes/ml.router.js`, `POST /ml/predict-category`, itself now a fully documented API workflow, **ML-API-11** (`verifyToken`-gated), which proxies to this endpoint with a 5000ms axios timeout. In turn called by `frontend/src/components/expensesHandling/AddExpense.js` via a 500ms-debounced `useEffect` on `expenseName` changes (skipping inputs under 3 characters and programmatic name changes).

### Success path

Valid `expenseName` → snapshot acquired → text cleaned → TF-IDF transform → RandomForest predict → label decoded → confidence computed → 200 with the four-field response.

### Failure paths and status codes

| Cause | This endpoint's response | Backend's forwarded response |
|---|---|---|
| No snapshot loaded | 200, `{"error": "no model is currently loaded"}` | Backend forwards the 200 body as-is (a success from the backend's perspective) |
| Any other internal exception | 200, `{"error": str(e)}` | Same — forwarded as 200 |
| ML service unreachable/timeout | N/A (never reached) | Backend: 503, `{"success": false, "message": "Prediction service unavailable"}` |
| ML service returns an ordinary 4xx | N/A (this endpoint has no validation-error branch beyond Pydantic 422) | Backend forwards status + body as-is |

### Concurrency behaviour

`get_snapshot()`'s lazy multi-worker reload (see ML-FLOW-01) means the model can differ between two concurrent calls to this endpoint if a new candidate was just activated — never a torn read within a single call.

### Security/privacy behaviour

This route requires `X-ML-Operations-Token`. The guard runs before inference, fails closed with `503` when `ML_OPERATIONS_TOKEN` is not configured, and returns `401` for a missing or invalid token. The Express proxy additionally requires the user's JWT via `verifyToken`.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `predict()` | Routing |
| Service | `ml-service/inference/predictor.py` | `predict_category()`, `preprocess_text()` | Pipeline |
| Runtime | `ml-service/inference/predictor_manager.py` | `predictor_manager` | Model state |
| Backend proxy | `backend/Routes/ml.router.js` | `POST /predict-category` | Auth + timeout + error translation |
| Frontend | `frontend/src/components/expensesHandling/AddExpense.js` | debounced `useEffect` | Trigger |

### Current implementation observations

- **Internal errors return HTTP 200, not a 5xx.** The backend's three-way error branch (no-response → 503; ML 4xx → forwarded; else → 500) never triggers for a caught internal predictor exception, because `predict_category()` always returns 200. The backend forwards that 200 body verbatim, so a "no model loaded" condition looks like a successful prediction response containing an `error` field, not a service failure, to anything downstream that doesn't specifically check for the `error` key.
- Full prediction-pipeline detail, including determinism, concurrency, and category-set behaviour, is documented once in **ML-FLOW-01** rather than duplicated here.

## Trace a prediction

Reference ML-FLOW-01

The in-memory path from raw text to a predicted category — the internal engine ML-API-08 calls.

Cleans input text, vectorizes it, runs it through the currently-loaded model, and decodes a category + confidence.

### Trigger

Every call to **ML-API-08** (`POST /predict-category`). No other endpoint or internal caller reaches `predict_category()`.

### Initial state

Whatever `RuntimeSnapshot` is currently assigned to `predictor_manager._snapshot` in this process — set at startup (ML-FLOW-02) and possibly refreshed since via this same flow's own lazy-reload check.

### Main components

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Entry | `inference/predictor.py` | `predict_category()`, `preprocess_text()` | Orchestrates the whole pipeline |
| Runtime state | `inference/predictor_manager.py` | `PredictorManager.get_snapshot()` | Snapshot acquisition + lazy reload |
| Model | scikit-learn (in-memory) | `RandomForestClassifier.predict/predict_proba` | Classification |
| Vectorizer | scikit-learn (in-memory) | `TfidfVectorizer.transform` | Feature extraction |
| Encoder | scikit-learn (in-memory) | `LabelEncoder.inverse_transform` | Label decoding |

### Data/artifact movement

Request text → cleaned string (in-memory) → TF-IDF sparse vector (in-memory) → predicted label index → decoded category string. Nothing is written to disk or MongoDB anywhere in this flow.

### State transitions

None persisted — this is a pure read-and-compute flow against already-loaded in-memory objects. The one piece of mutable state touched is `predictor_manager`'s own throttled manifest-check timer, updated on every call regardless of whether a reload actually happens.

### Success path

`get_snapshot()` returns a non-`None` snapshot → text cleaned → vectorized → predicted → decoded → confidence computed → structured dict returned.

### Rejection/failure path

Every step is wrapped in one `try/except Exception` inside `predict_category()`; any failure (no snapshot, a transform error, an unexpected shape mismatch) is caught and returned as `{"error": str(e)}` — never raised to the FastAPI layer, so this flow itself never produces a non-200 response.

### Concurrency controls

`get_snapshot()`'s reload path uses `self._reload_attempt_lock.acquire(blocking=False)` so at most one thread per process performs a reload at a time; every other concurrent caller in that moment simply uses the still-valid current snapshot. `swap_in()`'s single attribute assignment is GIL-atomic, so a concurrent reader can only ever see a complete old or complete new snapshot, never a half-built mix.

### Persistence effects

None. This flow never writes to MongoDB, the filesystem, or any artifact.

### Runtime/in-memory effects

May trigger a lazy reload of `predictor_manager._snapshot` if the manifest's generation has advanced since the last check (throttled by `ML_MANIFEST_CHECK_INTERVAL_SECONDS`, default 5s) — see ML-FLOW-06 for how that generation advances in the first place.

### Recovery behaviour

A reload failure during this flow's snapshot check is caught, logged (`runtime_reload_failed`), and never touches the live snapshot — the old, still-valid model keeps serving predictions.

### Backend/frontend impact

Feeds ML-API-08's response directly, which the backend forwards to the frontend's pre-submission category pre-fill (see ML-FLOW-09).

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Pipeline | `ml-service/inference/predictor.py` | `predict_category()`, `preprocess_text()` | Full flow |
| Runtime state | `ml-service/inference/predictor_manager.py` | `get_snapshot()` | State acquisition |

### Confirmed limitations

- **Global, not per-user.** One `RuntimeSnapshot` serves every caller in the process — a prediction for one user's expense is generated by a model trained on every user's pooled data (see ML-FLOW-03).
- **Model can change mid-session.** Two consecutive predictions from the same user, moments apart, can be answered by two different model versions if a reload happened in between.
- **Not semantic understanding.** TF-IDF + RandomForest is conventional text classification; confidence is the model's own maximum class probability, not a calibrated certainty measure, and is only as meaningful as the underlying estimator's own probability calibration (RandomForest's `predict_proba` is a vote fraction, not a true probability).
- **Category set is dynamic, never assumed fixed** — whatever `labelEncoder.classes_` currently contains, sourced from the most recently activated model's own training run.

## Generate a description

Reference ML-API-09

Templated description text — despite living under `inference/`, involves no trained model at all.

Produces a short human-readable description for an expense when the user submitted none, using keyword rules and category templates.

### Endpoint and method

`POST /generate-description` — `app.py:527`, `@app.post("/generate-description")`.

### Request schema and validation

```python
class DescriptionRequest(BaseModel):
    expenseName: str
    expenseCategory: str
    expenseAmount: float
```

All three required by Pydantic; no further validation (no allow-list check on `expenseCategory` — an unrecognized category simply falls through to the `"Others"` template bucket via `.get(category, CATEGORY_TEMPLATES["Others"])`).

### Route/dependency order

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `generate_description_api()` | Delegates directly |
| Service | `ml-service/inference/descriptionGenerator.py` | `generate_description_response()` | Full rule-based pipeline |

### Handler/service behaviour

Three-step rule pipeline, no ML model, no MongoDB:
1. `generate_keyword_description()` — first substring match against a fixed `KEYWORD_RULES` dict (e.g. `"uber"` → `"Cab ride"`) wins.
2. If no keyword matched, `random.choice()` over `CATEGORY_TEMPLATES[category]` (falls back to the `"Others"` bucket for an unrecognized category).
3. If `amount > 5000`, prepends `"High-value "` to the chosen text (wrapped in a bare `try/except`, silently skipped on a non-numeric amount).

### Model/data dependencies

None. Entirely computed from the request body against two static Python dicts (`CATEGORY_TEMPLATES`, `KEYWORD_RULES`).

### Response schema

`{"description": str}`.

### Confirmed caller

**Yes** — `backend/Controllers/ExpenseControllers/addexpense.js`, inside the `addExpense` controller, only when `!expenseDescription || expenseDescription.trim() === ''`. 5000ms axios timeout.

### Success path

Request → keyword match or template fallback → optional amount enrichment → 200, `{"description": ...}` → backend writes this into `expenseDescription` before `newExpense.save()`.

### Failure paths and status codes

| Cause | Status |
|---|---|
| Missing/wrong-typed field | 422 (Pydantic) |
| Any other exception | Not explicitly caught inside this handler — would surface as a FastAPI 500, though no such path is evident given the pipeline's simplicity |
| Backend-side timeout/unreachable | Backend catches locally; see observation below |

### Concurrency behaviour

Stateless, no shared mutable state, no model, no lock — safe under unlimited concurrency.

### Security/privacy behaviour

This route requires `X-ML-Operations-Token` before it generates a description. The guard fails closed with `503` if the service token is not configured and returns `401` for a missing or invalid token. No sensitive data is returned beyond a generated description string.

### Files involved

| Layer | File | Function/class | Purpose |
|---|---|---|---|
| Route | `ml-service/app.py` | `generate_description_api()` | Routing |
| Service | `ml-service/inference/descriptionGenerator.py` | `generate_description_response()`, `generate_keyword_description()`, `generate_description()` | Full rule pipeline |
| Backend caller | `backend/Controllers/ExpenseControllers/addexpense.js` | `addExpense` | Trigger + fallback |

### Current implementation observations

- **Confirmed fallback-text discrepancy.** On any exception, `addexpense.js`'s catch block logs `'ML description generation failed, falling back to "Others"'` but actually sets `finalDescription = ""` — the log message and the real fallback value disagree. A confirmed finding, not fixed per this audit's scope.
- A failure here never blocks expense creation — the backend catches it locally and proceeds with an empty description.
