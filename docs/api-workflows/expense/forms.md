[Expenses and recurring payments](README.md) / [API guides](../README.md)

# Entry and editing in the client

- [Suggest a category](#suggest-a-category)
- [Load the edit form](#load-the-edit-form)
- [Edit a saved entry](#edit-a-saved-entry)

## Suggest a category

Reference FLOW-01

A combined workflow, not an endpoint. It spans **two independent requests**: an advisory
category prediction, and — only if the user submits — the ordinary create call
([API-05](writes.md#create-an-expense)). Nothing is written between them.

### Trigger

Typing in the **Name of the Expense** field. The effect is keyed on `expenseName`, so every
keystroke re-runs it, and three conditions must hold before a request is made:

```js
if (programmaticNameRef.current === expenseName) return;   // 1. not a programmatic fill
programmaticNameRef.current = null;
if (expenseName.trim().length < 3) return;                 // 2. at least three characters
// 3. survive the 500 ms debounce without another keystroke
```

Nothing else triggers prediction. Editing the category, the amount, the date or the
description never does, and prediction does **not** run on the update path — an edit-loaded
name is suppressed by the same ref (see [FLOW-02](#edit-a-saved-entry)).

### Input and form state

| State | Owner | Set by |
|---|---|---|
| `expenseName` | `AddExpense` | Typing, bill prefill, or edit hydration |
| `expenseCategory` | `AddExpense` | Typing **or** a prediction |
| `mlPredictedCategory` | `AddExpense` | A prediction only |
| `mlConfidence` | `AddExpense` | A prediction only; reset to `null` when a new one starts |
| `mlLoading` | `AddExpense` | Drives the three-dot indicator under the category field |
| `programmaticNameRef` | `AddExpense` (a ref) | Bill prefill and edit hydration |

All plain component state — no Context, no query cache. Prediction state is cleared only in
the create mutation's `onSuccess`.

### API dependencies

| Request | Owner | Counted here? |
|---|---|---|
| `POST /ml/predict-category` | **ML module** — `backend/Routes/ml.router.js`, proxying to `${ML_ROUTE}/predict-category` | No. Shown as an external dependency |
| `POST /expense/add-expense` | Expense module | No. Documented as [API-05](writes.md#create-an-expense) |

The prediction route is not counted as an Expense API: it lives on the `/ml` mount, its
purpose is prediction rather than expense management, and its body, model and confidence
semantics belong to the ML service. **The full ML training and model lifecycle is out of
scope here and is marked for the ML module.**

What the proxy does contribute to this flow:

- a bounded `PREDICT_TIMEOUT_MS = 5000` on the upstream call;
- three distinguished failure modes — `503` when the service is unreachable or slow, the
  ML service's own 4xx forwarded verbatim, and `500` for anything else;
- the successful body forwarded unchanged: `expenseName`, `cleanedText`,
  `predictedCategory`, `confidence`.

The frontend calls it with a bare `window.fetch`, **not** the shared axios client, so it
reads the token from `localStorage` itself and handles 401 by calling `forceReauth()`
directly.

### Prediction and transformation

```js
const controller = new AbortController();
const debounceTimer = setTimeout(async () => {
    setCategory('');
    setMlConfidence(null);
    setMlLoading(true);
    // ... fetch with signal: controller.signal ...
    if (data.predictedCategory) {
        setCategory(data.predictedCategory);
        setMlConfidence(data.confidence);
        setMlPredictedCategory(data.predictedCategory);
    }
}, 500);
return () => { clearTimeout(debounceTimer); controller.abort(); };
```

| Concern | Implementation |
|---|---|
| Debounce | 500 ms, cleared by the effect cleanup on each keystroke |
| Stale responses | **Prevented.** The cleanup aborts the in-flight request, and an `AbortError` is swallowed as "superseded, not an error" |
| Cancellation | Yes — the same `AbortController`, also fired on unmount |
| Confidence used | **Displayed only.** No threshold gates whether the prediction is applied |
| Override | Always. The field is a plain text input, never disabled |
| Failure blocking submit | **No.** Every non-OK response returns silently and the field stays empty |
| Persistence by prediction | **None.** Prediction writes into React state and nothing else |

At submit time the client applies `normalizeCategory`, so the saved value is title-cased:
`normalizeCategory("food")` → `"Food"`.

### User review and override

The predicted value lands in an ordinary `<input type="text" maxLength={20} required>`. The
user can accept it, edit it or replace it. Two behaviours are worth stating precisely:

- **Typing the category never re-triggers prediction** — the effect depends on
  `expenseName` alone.
- **Editing the name after choosing a category discards that choice**, because
  `setCategory('')` runs at the start of the debounced callback, before the request.

### Persistence boundary

Nothing is written until `handleSubmit` runs. That single request creates up to two
documents:

```js
const { hasPrediction, corrected: mlCorrected } = deriveMlCorrection(
  mlPredictedCategory, expenseCategory);

if (hasPrediction && mlConfidence !== undefined) {
    const mlFeedback = new MlFeedbackModel({
        expenseName, predictedCategory: mlPredictedCategory,
        actualCategory: expenseCategory, confidence: mlConfidence,
        corrected: mlCorrected,
        status: mlCorrected ? 'pending' : null,
        userId: user._id
    });
    await mlFeedback.save();
}
```

| Case | Feedback row |
|---|---|
| Prediction accepted as-is | written, `corrected: false`, `status: null` |
| Prediction overridden | written, `corrected: true`, `status: 'pending'` |
| No prediction (`mlPredictedCategory` empty) | **no row at all** |

**The client's `wasMlCorrected` flag is not trusted for this verdict.** `deriveMlCorrection`
recomputes it server-side from the predicted versus saved category, case- and
whitespace-insensitively. Verified by running both implementations side by side: for
`predicted = "Food"` and a typed `"food"`, the client computes `false` and the server also
derives `corrected: false`, because `normalizeCategory` has already title-cased the typed
value to `"Food"`.

The raw client flag is nonetheless still stored on the *expense* document.

### Cache effects

Prediction touches no cache — server-side or client-side. The save carries all of
[API-05's](writes.md#create-an-expense-10-redis-and-frontend-cache-invalidation) invalidation:
`clearUserExpenseCache`, `refreshReport`, and four TanStack Query prefixes.

### Failure and recovery behaviour

| Failure | What the user sees | Recovery |
|---|---|---|
| Missing `REACT_APP_BACKEND_URL` | Nothing — thrown into the same silent catch | Type the category manually |
| `503` prediction service unavailable | Nothing. The dots stop, the field stays empty | Manual entry; submit is unaffected |
| `429` on `/ml` | **Deliberately silent** — no toast per keystroke | Prediction resumes after the window |
| `401` | `forceReauth()` — storage and query cache cleared, back to the login screen | Sign in again |
| Aborted (superseded) | Nothing; treated as normal | — |
| Save fails | Error toast; **the form keeps every value, including the prediction** | Resubmit |

Retrying a prediction is always safe: it writes nothing.

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI | `frontend/src/components/expensesHandling/AddExpense.js` | prediction `useEffect` | Debounce, abort, apply |
| UI | same | `normalizeCategory` | Title-cases the saved category |
| UI | same | `programmaticNameRef` | Suppresses prediction for a non-typed name |
| API | `frontend/src/api/handleApiError.js` | `forceReauth` | 401 path for the bare fetch |
| Route | `backend/Routes/ml.router.js` | `POST /predict-category` | Proxy with a 5 s timeout |
| Controller | `backend/Controllers/ExpenseControllers/addexpense.js` | `deriveMlCorrection` | Server-side correction verdict |
| Model | `backend/config/Schemas.js` | `MlFeedbackModel` | Training feedback row |
| External | `ml-service/app.py` | `POST /predict-category` | The model itself — **documented under the ML module** |

<a name="suggest-a-category-10-current-implementation-observations"></a>

### Current implementation observations

**Correctness**

1. **Choosing a category first, then editing the name, silently discards the choice.**
   `setCategory('')` runs at the top of the debounced callback. If the request then fails
   or returns no category, the field is left empty and nothing explains why.
2. **Prediction telemetry can outlive the name it describes.** `mlPredictedCategory` and
   `mlConfidence` are cleared **only** in the create mutation's `onSuccess`. Predict a
   category for "coffee", then open the bill scanner and prefill "FRESH MART": the ref
   suppresses a new prediction, but the old telemetry is still in state and is submitted —
   producing an `mlFeedback` row whose `expenseName` and `predictedCategory` came from
   different expenses.
3. **`normalizeCategory` capitalises after an apostrophe**, so an accepted prediction of
   `don't care` would be saved as `Don'T Care` and then read back as a *correction*.
4. **Confidence is decorative.** A 12% and a 99% prediction are applied identically; no
   threshold, no styling difference beyond the number, no warning.

**Security / operational**

5. **Prediction calls are bounded only by the shared IP limiter.** 150 requests per 15
   minutes across *all* `/ml` routes, shared by everyone behind one NAT. The 500 ms
   debounce is the real throttle.
6. **No ML-service URL or key reaches the browser.** The frontend calls
   `REACT_APP_BACKEND_URL/ml/predict-category`; `ML_ROUTE` stays server-side. Recorded as
   a positive.
7. **Client telemetry is stored unvalidated** on the expense — see
   [API-05](writes.md#create-an-expense-15-current-implementation-observations). The
   feedback row's verdict is the part that is protected.
8. **A raw `fetch` bypasses the shared interceptor**, so this one call re-implements the
   401 path by hand. It works, but the 429 and 409 handling that every other call inherits
   is absent by design here.

**Reliability**

9. **Every prediction failure is silent.** `console.log` only. A permanently down ML
   service is indistinguishable from a short name.
10. **`console.log("ML Prediction:", data)` ships to production**, printing the predicted
    category and score on every keystroke burst.
11. **The feedback row is saved before the expense**, so a failed insert leaves an orphan.

**Maintainability**

12. **Two sources for the same fact.** `wasMlCorrected` is stored on the expense from the
    client while `corrected` on the feedback row is derived on the server. The controller's
    own comment flags this as a compatibility step pending migration.

**Related:** [API-05 — create](writes.md#create-an-expense) ·
[FLOW-02 — retrieval-assisted edit](#edit-a-saved-entry) ·
[BILLS-FLOW-01 — scan to saved expense](../bills/scan.md#save-a-scanned-expense)

## Load the edit form

Reference API-09

`GET /expense/expense-edit-data`

> **Created during the repository-wide API coverage gate.** Previously this endpoint was
> cross-linked only from [FLOW-02](#edit-a-saved-entry), which is not a
> substitute for its own API document under this corpus's coverage rules. This is now
> that document. FLOW-02 continues to describe the combined retrieval-then-edit user
> journey and cross-links this document rather than duplicating it.

Fetches one expense by ID so the Add/Edit form can pre-fill its five fields when a user
opens an existing expense for editing.

### Endpoint and HTTP method

| | |
|---|---|
| **Method** | `GET` |
| **Path** | `/expense/expense-edit-data` |
| **Mount** | `app.use("/expense", apiLimiter, expenseRouter)` → `router.get('/expense-edit-data', verifyToken, geteditexpense)` |
| **Middleware order** | `apiLimiter` → `verifyToken` → `geteditexpense` |
| **Auth** | Required — Bearer JWT |
| **Rate limiting** | `apiLimiter`, shared with every other `/expense` route |
| **Server cache** | None — confirmed no Redis read/write in `geteditexpense.js` |

### Request structure

```http
GET /expense/expense-edit-data?expenseId=<id> HTTP/1.1
Authorization: Bearer <jwt>
```

`expenseId` is a required query parameter — `req.query.expenseId`. No request body.

### Request validation behaviour

| Check | Where | On failure |
|---|---|---|
| JWT valid, user exists | `verifyToken`, then `UserModel.findById` | `401` |
| `expenseId` is a valid Mongo ObjectId | `mongoose.Types.ObjectId.isValid(expenseId)` | `400 "Invalid expense ID"` |
| Expense exists and belongs to this user | `ExpenseModel.findOne({ userId, _id })` | `404 "Expense not found"` |

No Joi schema — validation is inline in the controller, matching `geteditexpense.js`
exactly.

### Processing behaviour

A single scoped `findOne`: `ExpenseModel.findOne({ userId: user._id, _id: expenseId })`.
No aggregation, no population, no transformation of the returned document.

### Response structure

```jsonc
{
  "message": "Expense Retrieved Successfully",
  "data": { "_id": "...", "expenseName": "...", "expenseCategory": "...",
            "expenseAmount": 42, "expenseDate": "2026-07-01T00:00:00.000Z",
            "expenseDescription": "..." },
  "success": true
}
```
`200` on success. `400`/`404`/`401` bodies all include `"success": false` and a
`message`. `500` on an unexpected error, generic message, error logged server-side only.

### Persistence behaviour

None — read-only. No write, no cache population.

### Frontend consumption

`frontend/src/components/expensesHandling/AddExpense.js`, inside a `useEffect` gated by
`isEdit.enableEdit && isEdit.expense_id`. Calls `getExpenseEditData` (in
`frontend/src/api/expenseApi.js`) through `queryClient.fetchQuery`, **not** a
`useQuery` hook — a direct imperative fetch routed through the TanStack Query cache so a
repeat edit-open within `staleTime` skips the network round trip. On success, five form
fields are populated (`expenseName`, `expenseCategory`, `expenseAmount`, `expenseDate`,
`expenseDescription`) and `programmaticNameRef.current` is set to the loaded name so the
ML-prediction effect doesn't immediately overwrite the loaded category.

### TanStack Query and cache behaviour

| | |
|---|---|
| Access pattern | `queryClient.fetchQuery({ queryKey: queryKeys.expenses.detail(id), queryFn })` — imperative, not `useQuery` |
| Cache key | `queryKeys.expenses.detail(isEdit.expense_id)` |
| Stale time | Whatever `expenses.detail` inherits from the global default — a repeat open within that window resolves from cache with no request |
| Invalidation | This key is included in every mutation's `["expenses"]` prefix invalidation (API-05/06/07), so a fresh edit after a save always refetches |
| Cancellation | `signal` is threaded through to `axios`, but `fetchQuery` (unlike a mounted `useQuery`) is not automatically aborted on unmount |

### Loading, success and error states

| State | Behaviour |
|---|---|
| Loading | `isSpinnerLoading` — a full-screen spinner overlay, same component used for create/update/delete |
| Success | Five fields populated; spinner clears |
| Error (400/404) | `console.error("Fetch failed:", data.message)` or `err.response?.data?.message` — **no toast, no UI error state**, form stays blank |
| Error (401/429/409) | Explicitly skipped by the component's own catch — the shared axios interceptor already surfaces these |
| Malformed `expenseId` in the URL/state | Returns `400`, handled the same as any other error — console only |

### Runtime/in-memory effects

`programmaticNameRef.current` is set to the loaded `expenseName` — a client-side ref used
to suppress the ML-prediction debounce effect from firing on the programmatically-loaded
name, so a fetch that resolves after the user has already started typing a new name would
overwrite it.

### Security and operational behaviour

| Concern | Finding |
|---|---|
| Auth | Required, correct — `verifyToken` before the controller |
| Cross-account access | Not possible — `userId` is always part of the query filter |
| ObjectId injection | Guarded — malformed IDs rejected with `400` before any query runs |
| Rate limiting | `apiLimiter`, shared with the rest of `/expense` |
| Information disclosure | The full expense document is returned verbatim, including internal `_id` — no field filtering, but nothing sensitive beyond what the user already owns |

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| Frontend | `frontend/src/components/expensesHandling/AddExpense.js` | edit-hydration `useEffect` | Trigger, field population, ref write |
| API client | `frontend/src/api/expenseApi.js` | `getExpenseEditData` | Thin axios wrapper |
| Interceptors | `frontend/src/api/axios.js` | `api` | Bearer token; 401/429/409 handling |
| Server mount | `backend/server.js` | `app.use("/expense", apiLimiter, expenseRouter)` | Rate limiter ahead of the router |
| Route | `backend/Routes/expense.routes.js` | `router.get('/expense-edit-data', verifyToken, geteditexpense)` | Route wiring |
| Auth | `backend/Middlewares/Auth.js` | `verifyToken` | JWT check |
| Controller | `backend/Controllers/ExpenseControllers/geteditexpense.js` | `geteditexpense` | Validation, scoped read |
| Model | `backend/config/Schemas.js` | `ExpenseModel` | Read target |

### Current implementation observations

**Summary:** Correctness 1 · Security / operational 1 · Reliability 2 · Maintainability 2

#### Correctness

1. **The response returns the raw document, including `_id` and every field**, rather
   than the five fields the form actually consumes — confirmed by comparing the
   controller's `res.json({ data: expense })` against the five `setX(...)` calls in
   `AddExpense.js`. Harmless today, but any future schema field is exposed to the client
   automatically with no allow-list.

#### Security / operational

2. **No length or shape validation on the returned data** beyond what the schema already
   enforces at write time — this route trusts the stored document completely, which is
   correct given ownership is checked, but means a previously-written bad value (e.g. from
   `PUT /expense/update-expense`'s lack of `runValidators`, documented in API-06) is
   returned and re-displayed without correction.

#### Reliability

3. **`fetchQuery` is not cancelled on unmount**, unlike the mounted `useQuery` hooks used
   elsewhere in this module (`useExpensesQuery`). Navigating away from the edit form mid-
   request lets the fetch resolve into a `queryClient` cache entry for a component that no
   longer reads it — harmless (no state update on an unmounted component, since the
   `.then` lives inside the `try` and only sets state that the unmounted component no
   longer renders) but inconsistent with the rest of the module's cancellation discipline.

4. **Failure is silent to the user.** Every error path — malformed ID, not found, or a
   500 — results only in a `console.error`; the form remains blank with no toast, no retry
   affordance, and no visual indication that anything went wrong.

#### Maintainability

5. **Accessed imperatively rather than via a dedicated hook.** Every other read in this
   module (`useExpensesQuery`) is a proper TanStack `useQuery` hook; this one is a direct
   `queryClient.fetchQuery` call inside a `useEffect` in `AddExpense.js` itself, which is
   why it had no natural "hook name" and was easy to overlook during earlier module passes.

## Edit a saved entry

Reference FLOW-02

A combined workflow, not an endpoint. One **retrieval** call hydrates the form, the user
changes what they want, and one **mutation** call saves it
([API-06](writes.md#update-an-expense)). The two are independent requests with no transaction
between them.

### Trigger

The edit icon on an expense card, or **Edit** in the mobile action menu:

```js
const handleEdit = () => {
  setIsEdit({ enableEdit: true, expense_id: expense._id });
  navigate("/add");
};
```

`isEdit` lives in `LandingPage`, so the id survives the route change. A second effect
clears it whenever the user navigates away from `/add`, which prevents a stale id from
re-opening edit mode later.

### Input and form state

`AddExpense` is one component in two modes. In edit mode it fills the same five pieces of
state it would otherwise collect by typing:

```js
const data = await queryClient.fetchQuery({
    queryKey: queryKeys.expenses.detail(isEdit.expense_id),
    queryFn: ({ signal }) => getExpenseEditData(isEdit.expense_id, signal),
});
if (data.data) {
    const exp = data.data;
    programmaticNameRef.current = exp.expenseName || '';
    setName(exp.expenseName || '');
    setCategory(exp.expenseCategory || '');
    setAmount(exp.expenseAmount || '');
    setDate(exp.expenseDate?.split('T')[0] || '');
    setDescription(exp.expenseDescription || '');
}
```

The submit button's label switches to **Update Expense**, and `handleSubmit` branches to
the update mutation instead of the create one. Everything else — the fields, the
sanitisers, the spinner, the toasts — is shared.

### API dependencies

| Request | Role | Counted here? |
|---|---|---|
| `GET /expense/expense-edit-data?expenseId=<ObjectId>` | Hydration | **No — it is a retrieval endpoint.** Shown as an upstream dependency |
| `PUT /expense/update-expense?editID=<ObjectId>` | Persistence | No. Documented as [API-06](writes.md#update-an-expense) |

Use [the edit form request](#load-the-edit-form) to retrieve one record. The [expense search endpoints](search.md) return lists and category views.

| | |
|---|---|
| Route | `router.get('/expense-edit-data', verifyToken, geteditexpense)` |
| Guard | `Types.ObjectId.isValid(req.query.expenseId)` → 400 |
| Query | `findOne({ userId: user._id, _id: expenseId })` → 404 when it misses |
| Redis | **None.** This read is not cached server-side |
| Response | `{ message, data: <full document>, success: true }` |

### Prediction suppression

The hydration deliberately protects the category it just loaded:

```js
programmaticNameRef.current = exp.expenseName || '';
setName(exp.expenseName || '');
```

On the next run of the prediction effect, `programmaticNameRef.current === expenseName`, so
it returns before doing anything. The stored category survives. As soon as the user edits
the name, the values differ, the ref is nulled, and prediction resumes normally.

This is the correct behaviour here — but it is the same mechanism that lets stale
prediction telemetry survive into a later save, described in
[FLOW-01](#suggest-a-category-10-current-implementation-observations).

### Transformation

One transform on the way in:

```js
setDate(exp.expenseDate?.split('T')[0] || '');
```

The stored `Date` serialises as `2026-07-30T00:00:00.000Z`, and `<input type="date">`
needs `2026-07-30`. Because the value was stored as UTC midnight in the first place, the
day part round-trips unchanged.

Nothing else is transformed. `expenseAmount` goes straight into a number input;
`setAmount(exp.expenseAmount || '')` turns a stored `0` into an empty string, though
[API-05](writes.md#create-an-expense) makes a zero-amount expense impossible to create in the
first place.

### User review and the persistence boundary

Every field stays editable, and nothing is written until submit. The whole form is sent,
never a diff — but [API-06](writes.md#update-an-expense-3-request-structure) applies its
five-name allow-list regardless, so `id`, `userId`, `isRecurring` and the ML telemetry
fields cannot be reached even though some of them were loaded into the component.

**The two requests are not atomic.** Between the read and the write, the expense may have
been changed or deleted in another tab or on another device. The write then answers 404
while the user's typed edits are still on screen.

### Cache effects

| Stage | Effect |
|---|---|
| Hydration read | Served through `queryClient.fetchQuery` on `expenses.detail(id)`. Inside the 5-minute `staleTime` it **skips the network entirely** |
| Hydration read (server) | No Redis on this route |
| Save | Full [API-06 propagation](writes.md#update-an-expense-10-redis-and-frontend-cache-invalidation): `clearUserExpenseCache`, `refreshReport`, four query prefixes |
| After the save | `expenses.detail(id)` is nested under `["expenses"]`, so the next edit-open refetches instead of replaying the pre-edit copy |

That last point is what keeps the flow self-consistent: the write invalidates the very
cache entry the read relies on.

### Failure and recovery behaviour

| Failure | What the user sees | Recovery |
|---|---|---|
| Malformed id (400) | Spinner clears, **empty form**, message in the console only | Navigate back and retry |
| Expense not found (404) on hydration | Same — empty form, no toast | Navigate back |
| Hydration network error | Same silent path; 401/429/409 are skipped because the interceptor already handled them | — |
| 401 anywhere | `forceReauth()` clears storage and the query cache | Sign in again |
| Save 404 (deleted in between) | Generic error toast; **edits are preserved on screen** | Re-create the expense |
| Save 500 (cast failure) | Generic error toast; edits preserved | Correct the value |

Retrying the save is safe — [API-06 is idempotent](writes.md#update-an-expense-12-retry-and-duplicate-submission-behaviour)
for the same payload.

### Files involved

| Layer | File | Function/Export | Purpose |
|---|---|---|---|
| UI | `frontend/src/components/expensesHandling/ExpenseItem.js` | `handleEdit` | Records the id, navigates |
| Shell | `frontend/src/components/landingPage/LandingPage.js` | `isEdit`, route-change effect | Holds and clears the target id |
| UI | `frontend/src/components/expensesHandling/AddExpense.js` | `fetchEditExpense` effect | Hydration, spinner, prediction hold |
| API | `frontend/src/api/expenseApi.js` | `getExpenseEditData(expenseId, signal)` | The hydration read |
| API | `frontend/src/api/expenseApi.js` | `updateExpense(editID, payload)` | The save |
| Query | `frontend/src/query/queryClient.js` | `queryClient` | `staleTime` 5 min, `gcTime` 30 min |
| Query | `frontend/src/query/queryKeys.js` | `queryKeys.expenses.detail` | The hydration cache key |
| Route | `backend/Routes/expense.routes.js` | `/expense-edit-data`, `/update-expense` | Both halves of the flow |
| Controller | `backend/Controllers/ExpenseControllers/geteditexpense.js` | `geteditexpense` | Scoped read |
| Controller | `backend/Controllers/ExpenseControllers/editExpense.js` | `editexpense` | Scoped, whitelisted write |

### Current implementation observations

**Correctness**

1. **A stale hydration is possible.** Inside the 5-minute `staleTime`, `fetchQuery` returns
   the cached document without asking the server. If the expense changed in another tab —
   and that tab's invalidation does not reach this one — the form loads and then saves
   values that were already superseded.
2. **A stored zero becomes an empty field.** `setAmount(exp.expenseAmount || '')` treats
   `0` as falsy. Unreachable through the UI today, because create rejects a zero — but
   [update accepts one](writes.md#update-an-expense-4-validation-behaviour), so a
   zero-amount expense produced by a direct API call would hydrate with a blank amount.
3. **The date transform assumes UTC storage.** It holds today because
   `<input type="date">` stores UTC midnight, but any change to how dates are written would
   shift the day silently.

**Security / operational**

4. **Both halves are ownership-scoped in the filter**, and both validate the ObjectId
   before querying. Recorded as a positive.
5. **The hydration response returns the full document**, including `mlPredictedCategory`,
   `mlConfidence` and `wasMlCorrected`. It is the caller's own row, so this is disclosure
   only to its owner, but the component uses none of those fields.

**Reliability**

6. **Every hydration failure is silent.** The catch deliberately skips 401/429/409 to avoid
   a duplicate toast, but the remaining cases — including 400 and 404 — reach only
   `console.error`. The user is left with a blank form and no explanation.
7. **The hydration request's `AbortSignal` is honoured** — `getExpenseEditData` accepts and
   forwards it, so navigating away mid-load cancels the request. Recorded as a positive,
   and worth contrasting with the bill upload, where the signal is
   [accepted but never passed](../bills/scan.md#upload-and-extract-a-receipt).
8. **No conflict detection.** Nothing carries a version or an `updatedAt`, so a
   last-write-wins overwrite between two tabs is undetectable.

**Related:** [API-06 — update](writes.md#update-an-expense) ·
[FLOW-01 — ML-assisted entry](#suggest-a-category) ·
[Expense search](search.md)
